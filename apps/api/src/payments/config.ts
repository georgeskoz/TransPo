import type { TaxRemitter } from '@transpo/pricing';
import { FakeGateway } from './fake-gateway';
import type { PaymentGateway } from './gateway';
import { StripeGateway } from './stripe-gateway';
import type { PaymentsConfig } from './service';

/**
 * Payments settings from the environment (see .env.example).
 *  PAYMENTS_PROVIDER = stripe | fake | off. Default: stripe when STRIPE_SECRET_KEY is set, else off.
 *  Live keys (sk_live_) are refused unless STRIPE_ALLOW_LIVE=1, so a test setup can't charge real cards.
 *  In production (NODE_ENV=production) payments must be Stripe with a webhook secret.
 *  STRIPE_PARCEL_SECRET_KEY (+ _PUBLISHABLE_KEY, _WEBHOOK_SECRET, _CONNECT_WEBHOOK_SECRET): a separate Stripe
 *  account for parcel deliveries. Without it, taxi rides and deliveries share the main account.
 *  STRIPE_APPLE_PAY_MERCHANT_ID / STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID: turns on Apple Pay in the rider app for that
 *  account, once its Apple certificate is uploaded to Stripe. Empty = cards only.
 *  STRIPE_ACCOUNT_LABEL / STRIPE_PARCEL_ACCOUNT_LABEL: who owns each account, shown to staff.
 */
export function paymentsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<PaymentsConfig, 'log'> | null {
  const provider = env.PAYMENTS_PROVIDER ?? (env.STRIPE_SECRET_KEY ? 'stripe' : 'off');
  const prod = env.NODE_ENV === 'production';
  if (prod && provider !== 'stripe') throw new Error('Production needs PAYMENTS_PROVIDER=stripe with STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.');
  if (provider === 'off') return null;

  let gateway: PaymentGateway;
  let parcelGateway: PaymentGateway | null = null;
  const accountSettings: PaymentsConfig['accountSettings'] = {
    taxi: {
      label: env.STRIPE_ACCOUNT_LABEL?.trim() || null,
      apple_pay_merchant_id: merchantId(env, 'STRIPE_APPLE_PAY_MERCHANT_ID'),
      webhook_secret_set: !!env.STRIPE_WEBHOOK_SECRET?.trim(), connect_webhook_secret_set: !!env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim(),
    },
  };
  if (provider === 'fake') {
    gateway = new FakeGateway();
    // Local runs: PAYMENTS_FAKE_PARCEL_ACCOUNT=1 simulates the separate deliveries account.
    if (env.PAYMENTS_FAKE_PARCEL_ACCOUNT === '1') parcelGateway = new FakeGateway({ account: 'parcel' });
  } else if (provider === 'stripe') {
    gateway = stripeAccount(env, {
      secret: 'STRIPE_SECRET_KEY', publishable: 'STRIPE_PUBLISHABLE_KEY', webhook: 'STRIPE_WEBHOOK_SECRET', connect: 'STRIPE_CONNECT_WEBHOOK_SECRET',
    }, prod);
    // A second, separate Stripe account for parcel deliveries (optional). Without it, deliveries use the main account.
    if (env.STRIPE_PARCEL_SECRET_KEY?.trim()) {
      if (env.STRIPE_PARCEL_SECRET_KEY.trim() === env.STRIPE_SECRET_KEY?.trim()) {
        throw new Error('STRIPE_PARCEL_SECRET_KEY is the same key as STRIPE_SECRET_KEY. Use the other Stripe account\'s key, or leave STRIPE_PARCEL_* empty to use one account for everything.');
      }
      if (env.STRIPE_PARCEL_SECRET_KEY.trim().startsWith('sk_live_') !== env.STRIPE_SECRET_KEY!.startsWith('sk_live_')) {
        throw new Error('STRIPE_SECRET_KEY and STRIPE_PARCEL_SECRET_KEY must both be test keys (sk_test_) or both live keys (sk_live_).');
      }
      parcelGateway = stripeAccount(env, {
        secret: 'STRIPE_PARCEL_SECRET_KEY', publishable: 'STRIPE_PARCEL_PUBLISHABLE_KEY', webhook: 'STRIPE_PARCEL_WEBHOOK_SECRET', connect: 'STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET',
      }, prod);
      accountSettings.parcel = {
        label: env.STRIPE_PARCEL_ACCOUNT_LABEL?.trim() || null,
        apple_pay_merchant_id: merchantId(env, 'STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID'),
        webhook_secret_set: !!env.STRIPE_PARCEL_WEBHOOK_SECRET?.trim(), connect_webhook_secret_set: !!env.STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET?.trim(),
      };
    } else if (['STRIPE_PARCEL_PUBLISHABLE_KEY', 'STRIPE_PARCEL_WEBHOOK_SECRET', 'STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET'].some((k) => env[k]?.trim())) {
      throw new Error('STRIPE_PARCEL_* is set without STRIPE_PARCEL_SECRET_KEY. Add the parcel account\'s secret key, or remove the other STRIPE_PARCEL_* lines.');
    }
    // Apple keeps one active certificate per merchant id, and each Stripe account needs its own certificate.
    if (accountSettings.parcel?.apple_pay_merchant_id && accountSettings.parcel.apple_pay_merchant_id === accountSettings.taxi?.apple_pay_merchant_id) {
      throw new Error('STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID must differ from STRIPE_APPLE_PAY_MERCHANT_ID: each Stripe account needs its own Apple merchant id.');
    }
  } else {
    throw new Error(`Unknown PAYMENTS_PROVIDER "${provider}" (use stripe, fake or off).`);
  }

  const remitter = (env.PAYMENTS_TAX_REMITTER ?? 'driver') as TaxRemitter;
  if (!['driver', 'platform', 'agent'].includes(remitter)) throw new Error('PAYMENTS_TAX_REMITTER must be driver, platform or agent.');
  // Quebec: licensed taxi operators dispatched by a répartiteur file their own GST/QST ('driver', the
  // default). A répondant under agreement with Revenu Québec remits it for its drivers ('agent'). See docs/QUEBEC.md.
  const qcRemitter = (env.QC_TAX_REMITTER || 'driver') as TaxRemitter;
  if (!['driver', 'platform', 'agent'].includes(qcRemitter)) throw new Error('QC_TAX_REMITTER must be agent, platform or driver.');
  const base = env.DRIVER_PAYOUT_RETURN_URL ?? 'transpodriver://payouts';
  return {
    gateway,
    parcelGateway,
    accountSettings,
    taxRemitter: remitter,
    quebecTaxRemitter: qcRemitter,
    driverReturnUrl: base,
    driverRefreshUrl: env.DRIVER_PAYOUT_REFRESH_URL ?? base,
    platform: {
      name: env.PLATFORM_LEGAL_NAME ?? 'TransPo',
      gst_hst_number: env.PLATFORM_GST_HST_NUMBER || null,
      qst_number: env.PLATFORM_QST_NUMBER || null,
    },
  };
}

/** An Apple merchant id ("merchant.ca.transpo"), or null when Apple Pay is off for the account. */
function merchantId(env: NodeJS.ProcessEnv, name: string): string | null {
  const id = env[name]?.trim();
  if (!id) return null;
  if (!id.startsWith('merchant.')) throw new Error(`${name} must be an Apple merchant id, such as merchant.ca.transpo.`);
  return id;
}

/**
 * One Stripe account from its four settings (secret key, publishable key and the two webhook
 * secrets: "Your account" events and "Connected accounts" events, both sent to the same URL).
 */
function stripeAccount(env: NodeJS.ProcessEnv, k: { secret: string; publishable: string; webhook: string; connect: string }, prod: boolean): StripeGateway {
  const key = env[k.secret]?.trim();
  if (!key) throw new Error(`PAYMENTS_PROVIDER=stripe needs ${k.secret} (sk_test_... until launch).`);
  if (key.startsWith('sk_live_') && env.STRIPE_ALLOW_LIVE !== '1') {
    throw new Error(`${k.secret} is a live key. Set STRIPE_ALLOW_LIVE=1 only when you are ready to take real payments.`);
  }
  if (prod && !env[k.webhook]?.trim()) throw new Error(`Production needs ${k.webhook}.`);
  if (prod && !env[k.connect]?.trim()) throw new Error(`Production needs ${k.connect} (the "Connected accounts" webhook destination, for driver payout accounts).`);
  const secrets = [env[k.webhook], env[k.connect]].filter((x) => x && x.trim()).map((x) => x!.trim()).join(',');
  return new StripeGateway({ secretKey: key, publishableKey: env[k.publishable]?.trim() || null, webhookSecret: secrets || null });
}

/** Platform commission, as a fraction of the pre-tax fare (PLATFORM_FEE_RATE, default 0). */
export function platformFeeRate(env: NodeJS.ProcessEnv = process.env): number {
  const r = Number(env.PLATFORM_FEE_RATE ?? 0);
  if (!Number.isFinite(r) || r < 0 || r >= 1) throw new Error('PLATFORM_FEE_RATE must be a fraction between 0 and 1, e.g. 0.20.');
  return r;
}
