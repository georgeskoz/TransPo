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
 */
export function paymentsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<PaymentsConfig, 'log'> | null {
  const provider = env.PAYMENTS_PROVIDER ?? (env.STRIPE_SECRET_KEY ? 'stripe' : 'off');
  const prod = env.NODE_ENV === 'production';
  if (prod && provider !== 'stripe') throw new Error('Production needs PAYMENTS_PROVIDER=stripe with STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.');
  if (provider === 'off') return null;

  let gateway: PaymentGateway;
  if (provider === 'fake') {
    gateway = new FakeGateway();
  } else if (provider === 'stripe') {
    const key = env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('PAYMENTS_PROVIDER=stripe needs STRIPE_SECRET_KEY (sk_test_... until launch).');
    if (key.startsWith('sk_live_') && env.STRIPE_ALLOW_LIVE !== '1') {
      throw new Error('STRIPE_SECRET_KEY is a live key. Set STRIPE_ALLOW_LIVE=1 only when you are ready to take real payments.');
    }
    if (prod && !env.STRIPE_WEBHOOK_SECRET) throw new Error('Production needs STRIPE_WEBHOOK_SECRET.');
    // Two Stripe webhook destinations, two signing secrets: payments ("Your account") and driver payout
    // accounts ("Connected accounts"). Both arrive at the same URL.
    const secrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_CONNECT_WEBHOOK_SECRET].filter((x) => x && x.trim()).join(',');
    if (prod && !env.STRIPE_CONNECT_WEBHOOK_SECRET) throw new Error('Production needs STRIPE_CONNECT_WEBHOOK_SECRET (the "Connected accounts" webhook destination, for driver payout accounts).');
    gateway = new StripeGateway({ secretKey: key, publishableKey: env.STRIPE_PUBLISHABLE_KEY ?? null, webhookSecret: secrets || null });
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

/** Platform commission, as a fraction of the pre-tax fare (PLATFORM_FEE_RATE, default 0). */
export function platformFeeRate(env: NodeJS.ProcessEnv = process.env): number {
  const r = Number(env.PLATFORM_FEE_RATE ?? 0);
  if (!Number.isFinite(r) || r < 0 || r >= 1) throw new Error('PLATFORM_FEE_RATE must be a fraction between 0 and 1, e.g. 0.20.');
  return r;
}
