// Stripe sends "Your account" and "Connected accounts" events from two webhook destinations, each
// signed with its own secret. The API must accept both at the same URL. No database needed.
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { StripeGateway } from '../src/payments/stripe-gateway';
import { paymentsConfigFromEnv } from '../src/payments/config';

const PLATFORM_SECRET = 'whsec_platform_test';
const CONNECT_SECRET = 'whsec_connect_test';
const stripe = new Stripe('sk_test_dummy');

function signed(event: object, secret: string) {
  const payload = JSON.stringify(event);
  return { body: Buffer.from(payload), sig: stripe.webhooks.generateTestHeaderString({ payload, secret }) };
}

const accountEvent = {
  id: 'evt_acct', object: 'event', type: 'account.updated', account: 'acct_driver',
  data: { object: { id: 'acct_driver', object: 'account', charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [], disabled_reason: null } } },
};
const refundEvent = { id: 'evt_ref', object: 'event', type: 'refund.updated', data: { object: { id: 're_1', object: 'refund', status: 'succeeded' } } };

describe('Stripe webhook secrets', () => {
  const gw = new StripeGateway({ secretKey: 'sk_test_dummy', publishableKey: null, webhookSecret: `${PLATFORM_SECRET},${CONNECT_SECRET}` });

  it('accepts events signed by either destination', () => {
    const a = signed(refundEvent, PLATFORM_SECRET);
    expect(gw.parseWebhook(a.body, a.sig).type).toBe('refund.updated');
    const b = signed(accountEvent, CONNECT_SECRET);
    expect(gw.parseWebhook(b.body, b.sig).type).toBe('account.updated');
  });

  it('refuses an event signed with an unknown secret', () => {
    const c = signed(refundEvent, 'whsec_someone_else');
    expect(() => gw.parseWebhook(c.body, c.sig)).toThrow(/signature/i);
  });

  it('production needs the Connected accounts secret', () => {
    const env = { NODE_ENV: 'production', PAYMENTS_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: PLATFORM_SECRET };
    expect(() => paymentsConfigFromEnv(env)).toThrow(/STRIPE_CONNECT_WEBHOOK_SECRET/);
    expect(() => paymentsConfigFromEnv({ ...env, STRIPE_CONNECT_WEBHOOK_SECRET: CONNECT_SECRET })).not.toThrow();
  });
});

describe('two Stripe accounts (taxi + parcel)', () => {
  const env = {
    NODE_ENV: 'production', PAYMENTS_PROVIDER: 'stripe',
    STRIPE_SECRET_KEY: 'sk_test_taxi', STRIPE_PUBLISHABLE_KEY: 'pk_test_taxi', STRIPE_WEBHOOK_SECRET: 'whsec_taxi', STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_taxi_connect',
    STRIPE_PARCEL_SECRET_KEY: 'sk_test_parcel', STRIPE_PARCEL_PUBLISHABLE_KEY: 'pk_test_parcel',
    STRIPE_PARCEL_WEBHOOK_SECRET: 'whsec_parcel', STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET: 'whsec_parcel_connect',
    STRIPE_ACCOUNT_LABEL: 'Taxi Co', STRIPE_PARCEL_ACCOUNT_LABEL: 'Parcel Co',
  };

  it('reads both accounts from the environment', () => {
    const cfg = paymentsConfigFromEnv(env)!;
    expect(cfg.gateway.publishableKey).toBe('pk_test_taxi');
    expect(cfg.parcelGateway!.publishableKey).toBe('pk_test_parcel');
    expect(cfg.accountSettings).toEqual({
      taxi: { label: 'Taxi Co', apple_pay_merchant_id: null, webhook_secret_set: true, connect_webhook_secret_set: true },
      parcel: { label: 'Parcel Co', apple_pay_merchant_id: null, webhook_secret_set: true, connect_webhook_secret_set: true },
    });
    // One account mode when the parcel keys are left out.
    const { STRIPE_PARCEL_SECRET_KEY: _a, STRIPE_PARCEL_PUBLISHABLE_KEY: _b, STRIPE_PARCEL_WEBHOOK_SECRET: _c, STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET: _d, ...one } = env;
    expect(paymentsConfigFromEnv(one)!.parcelGateway).toBeNull();
  });

  it('turns Apple Pay on per account, each with its own Apple merchant id', async () => {
    const { PaymentsService } = await import('../src/payments/service');
    const both = { ...env, STRIPE_APPLE_PAY_MERCHANT_ID: 'merchant.ca.transpo', STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID: 'merchant.ca.transpo.parcel' };
    const info = (e: NodeJS.ProcessEnv) => new PaymentsService(null as never, { ...paymentsConfigFromEnv(e)!, log: () => undefined } as never, null as never).accountInfo().map((a) => a.apple_pay);
    expect(info(both)).toEqual([true, true]);
    expect(info({ ...both, STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID: '' })).toEqual([true, false]);
    expect(() => paymentsConfigFromEnv({ ...both, STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID: 'merchant.ca.transpo' })).toThrow(/must differ/);
    expect(() => paymentsConfigFromEnv({ ...both, STRIPE_APPLE_PAY_MERCHANT_ID: 'ca.transpo' })).toThrow(/Apple merchant id/);
  });

  it('refuses a parcel setup that would mix accounts or modes', () => {
    expect(() => paymentsConfigFromEnv({ ...env, STRIPE_PARCEL_SECRET_KEY: 'sk_test_taxi' })).toThrow(/same key/);
    expect(() => paymentsConfigFromEnv({ ...env, STRIPE_PARCEL_SECRET_KEY: 'sk_live_parcel', STRIPE_ALLOW_LIVE: '1' })).toThrow(/both be test keys/);
    expect(() => paymentsConfigFromEnv({ ...env, STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET: '' })).toThrow(/STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET/);
    expect(() => paymentsConfigFromEnv({ ...env, STRIPE_PARCEL_SECRET_KEY: '' })).toThrow(/without STRIPE_PARCEL_SECRET_KEY/);
  });

  it('tells which account a webhook came from by the secret that verifies it', async () => {
    const { PaymentsService } = await import('../src/payments/service');
    const cfg = paymentsConfigFromEnv(env)!;
    const svc = new PaymentsService({} as never, cfg, async () => { throw new Error('unused'); });
    const p = signed(refundEvent, 'whsec_parcel_connect');
    expect(svc.parseWebhook(p.body, p.sig)).toMatchObject({ account: 'parcel', event: { type: 'refund.updated' } });
    const t = signed(refundEvent, 'whsec_taxi');
    expect(svc.parseWebhook(t.body, t.sig).account).toBe('taxi');
    const x = signed(refundEvent, 'whsec_someone_else');
    expect(() => svc.parseWebhook(x.body, x.sig)).toThrow(/signature/i);
    expect(svc.accountFor('parcel')).toBe('parcel');
    expect(svc.accountFor('taxi')).toBe('taxi');
  });
});
