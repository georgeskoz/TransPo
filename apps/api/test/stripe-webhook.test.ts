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
