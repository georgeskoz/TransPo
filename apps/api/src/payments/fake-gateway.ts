import { randomUUID } from 'node:crypto';
import { GatewayError, type BalanceTxn, type CardSummary, type CheckoutSession, type GatewayEvent, type IntentResult, type PaymentGateway, type PayoutAccountStatus } from './gateway';

/**
 * In-memory stand-in for Stripe, for tests and for running the apps locally without a Stripe
 * account (PAYMENTS_PROVIDER=fake). Never use in production.
 *
 * Test cards mirror Stripe's test payment methods:
 *   pm_card_visa                       approves
 *   pm_card_chargeDeclined             declines
 *   pm_card_threeDSecure2Required      needs 3-D Secure (call completeAction to finish it)
 */
export class FakeGateway implements PaymentGateway {
  readonly name = 'fake' as const;
  readonly publishableKey = null;
  /** opts.account names the fake Stripe account (two fakes stand in for the taxi and parcel accounts);
   *  its webhooks are signed "fake" (main) or "fake-<account>". */
  constructor(private opts: { account?: string } = {}) {}
  private get signature() { return this.opts.account ? `fake-${this.opts.account}` : 'fake'; }
  async describeAccount() {
    return { id: `acct_fake_${this.opts.account ?? 'main'}`, name: `Fake ${this.opts.account ?? 'main'} account`, email: null, livemode: false };
  }
  readonly intents = new Map<string, IntentResult & { capture_method: 'manual' | 'automatic' }>();
  readonly cards = new Map<string, CardSummary[]>();
  readonly accounts = new Map<string, PayoutAccountStatus>();
  readonly transfers = new Map<string, { account_id: string; amount_cents: number; reversed_cents: number; source_charge_id: string | null }>();
  readonly refunds = new Map<string, { payment_intent_id: string; amount_cents: number }>();
  private keys = new Map<string, unknown>();
  /** What Stripe's balance would show: charges (2.9 % + 30 c fee), refunds, transfers, reversals. */
  readonly balance: BalanceTxn[] = [];
  private book(type: string, source_id: string, amount: number, fee = 0) {
    this.balance.push({ id: `txn_fake_${randomUUID().slice(0, 12)}`, type, source_id, amount_cents: amount, fee_cents: fee, net_cents: amount - fee, created: new Date().toISOString() });
  }
  private bookCharge(i: IntentResult) {
    if (i.charge_id && i.captured_cents > 0) this.book('charge', i.charge_id, i.captured_cents, Math.round(i.captured_cents * 0.029) + 30);
  }

  async listBalanceTransactions(from: Date, to: Date) {
    return this.balance.filter((t) => t.created >= from.toISOString() && t.created < to.toISOString());
  }

  private once<T>(key: string, make: () => T): T {
    if (!this.keys.has(key)) this.keys.set(key, make());
    return this.keys.get(key) as T;
  }

  async createCustomer(input: { user_id: string }) {
    return this.once(`customer:${input.user_id}`, () => `cus_fake_${input.user_id.slice(0, 8)}_${randomUUID().slice(0, 4)}`);
  }

  async startCardSetup(customerId: string) {
    return { setup_intent_client_secret: `seti_fake_${customerId}_secret`, customer_session_client_secret: null };
  }

  /** What the card form does on a real device: attach a card to the customer. */
  addCard(customerId: string, paymentMethodId = 'pm_card_visa'): CardSummary {
    const brand = paymentMethodId.includes('mastercard') ? 'mastercard' : 'visa';
    const last4 = paymentMethodId.includes('Declined') ? '0002' : paymentMethodId.includes('threeDSecure') ? '3155' : brand === 'mastercard' ? '4444' : '4242';
    const card = { id: `${paymentMethodId}_${randomUUID().slice(0, 6)}`, brand, last4, exp_month: 12, exp_year: 2030 };
    this.cards.set(customerId, [...(this.cards.get(customerId) ?? []), card]);
    return card;
  }

  async listCards(customerId: string) { return this.cards.get(customerId) ?? []; }

  async removeCard(customerId: string, paymentMethodId: string) {
    const list = this.cards.get(customerId) ?? [];
    if (!list.some((c) => c.id === paymentMethodId)) throw new GatewayError('Card not found', 'card_not_found', 404);
    this.cards.set(customerId, list.filter((c) => c.id !== paymentMethodId));
  }

  readonly deletedCustomers = new Set<string>();
  async deleteCustomer(customerId: string) {
    this.cards.delete(customerId);
    this.deletedCustomers.add(customerId);
  }

  async authorize(input: Parameters<PaymentGateway['authorize']>[0]): Promise<IntentResult> {
    return this.once(input.idempotency_key, () => {
      const id = `pi_fake_${randomUUID().slice(0, 12)}`;
      const declined = input.payment_method_id.startsWith('pm_card_chargeDeclined');
      const needs3ds = input.payment_method_id.startsWith('pm_card_threeDSecure');
      const capture = input.capture ? 'automatic' as const : 'manual' as const;
      const status = declined ? 'failed' : needs3ds && !input.off_session ? 'requires_action' : needs3ds ? 'failed' : capture === 'automatic' ? 'captured' : 'authorized';
      const intent = {
        id, status, amount_cents: input.amount_cents, captured_cents: status === 'captured' ? input.amount_cents : 0,
        charge_id: status === 'authorized' || status === 'captured' ? `ch_fake_${id.slice(8)}` : null,
        client_secret: `${id}_secret`, failure_code: declined ? 'generic_decline' : needs3ds && input.off_session ? 'authentication_required' : null,
        capture_method: capture,
      } satisfies IntentResult & { capture_method: 'manual' | 'automatic' };
      this.intents.set(id, intent);
      if (status === 'captured') this.bookCharge(intent);
      return strip(intent);
    });
  }

  /** The rider finished 3-D Secure in the app. */
  completeAction(id: string): IntentResult {
    const i = this.mustGet(id);
    if (i.status !== 'requires_action') return strip(i);
    i.status = i.capture_method === 'automatic' ? 'captured' : 'authorized';
    i.charge_id = `ch_fake_${id.slice(8)}`;
    if (i.status === 'captured') { i.captured_cents = i.amount_cents; this.bookCharge(i); }
    return strip(i);
  }

  async getIntent(id: string) { return strip(this.mustGet(id)); }

  async capture(id: string, amount_cents: number, key: string) {
    return this.once(key, () => {
      const i = this.mustGet(id);
      if (i.status !== 'authorized') throw new GatewayError(`Cannot capture a ${i.status} payment`, 'payment_intent_unexpected_state', 409);
      if (amount_cents > i.amount_cents) throw new GatewayError('Amount exceeds authorization', 'amount_too_large', 400);
      i.status = 'captured';
      i.captured_cents = amount_cents;
      this.bookCharge(i);
      return strip(i);
    });
  }

  async cancel(id: string, key: string) {
    return this.once(key, () => {
      const i = this.mustGet(id);
      if (i.status === 'captured') throw new GatewayError('Cannot cancel a captured payment', 'payment_intent_unexpected_state', 409);
      i.status = 'cancelled';
      return strip(i);
    });
  }

  async refund(input: Parameters<PaymentGateway['refund']>[0]) {
    return this.once(input.idempotency_key, () => {
      const i = this.mustGet(input.payment_intent_id);
      const done = [...this.refunds.values()].filter((r) => r.payment_intent_id === i.id).reduce((s, r) => s + r.amount_cents, 0);
      if (i.status !== 'captured' || done + input.amount_cents > i.captured_cents) throw new GatewayError('Refund exceeds charge', 'amount_too_large', 400);
      const id = `re_fake_${randomUUID().slice(0, 12)}`;
      this.refunds.set(id, { payment_intent_id: i.id, amount_cents: input.amount_cents });
      this.book('refund', id, -input.amount_cents);
      return { id, status: 'succeeded' as const };
    });
  }

  async createPayoutAccount(input: { driver_id: string }) {
    return this.once(`payout-account:${input.driver_id}`, () => {
      const a: PayoutAccountStatus = { id: `acct_fake_${randomUUID().slice(0, 10)}`, details_submitted: false, payouts_enabled: false, transfers_active: false, requirements_due: ['external_account', 'individual.dob.day'], destination: null };
      this.accounts.set(a.id, a);
      return { ...a };
    });
  }

  /** What Stripe-hosted onboarding does when the driver finishes it. */
  completeOnboarding(accountId: string): PayoutAccountStatus {
    const a = this.accounts.get(accountId)!;
    Object.assign(a, { details_submitted: true, payouts_enabled: true, transfers_active: true, requirements_due: [], destination: { kind: 'bank_account', name: 'TD Canada Trust', last4: '6789' } });
    return { ...a };
  }

  async getPayoutAccount(id: string) {
    const a = this.accounts.get(id);
    if (!a) throw new GatewayError('No such account', 'account_not_found', 404);
    return { ...a };
  }

  async onboardingLink(accountId: string, urls: { return_url: string }) {
    return `https://connect.stripe.test/setup/${accountId}?return=${encodeURIComponent(urls.return_url)}`;
  }

  async dashboardLink(accountId: string) { return `https://connect.stripe.test/express/${accountId}`; }

  async transfer(input: Parameters<PaymentGateway['transfer']>[0]) {
    return this.once(input.idempotency_key, () => {
      const a = this.accounts.get(input.account_id);
      if (!a?.transfers_active) throw new GatewayError('Destination cannot receive transfers', 'account_inactive', 409);
      const id = `tr_fake_${randomUUID().slice(0, 12)}`;
      this.transfers.set(id, { account_id: input.account_id, amount_cents: input.amount_cents, reversed_cents: 0, source_charge_id: input.source_charge_id });
      this.book('transfer', id, -input.amount_cents);
      return { id };
    });
  }

  async reverseTransfer(input: { transfer_id: string; amount_cents: number; idempotency_key: string }) {
    this.once(input.idempotency_key, () => {
      const t = this.transfers.get(input.transfer_id)!;
      if (t.reversed_cents + input.amount_cents > t.amount_cents) throw new GatewayError('Reversal exceeds transfer', 'amount_too_large', 400);
      t.reversed_cents += input.amount_cents;
      this.book('transfer_refund', input.transfer_id, input.amount_cents);
      return true;
    });
  }

  readonly checkouts = new Map<string, CheckoutSession & { amount_cents: number; metadata: Record<string, string>; success_url: string }>();
  async createCheckout(input: Parameters<NonNullable<PaymentGateway['createCheckout']>>[0]): Promise<CheckoutSession> {
    return this.once(input.idempotency_key, () => {
      const id = `cs_fake_${randomUUID().slice(0, 12)}`;
      const success = input.success_url.replace('{CHECKOUT_SESSION_ID}', id);
      // No Stripe page: the "page" is the success link with fake_paid=1, which pays it (see completeCheckout).
      const s = { id, url: `${success}${success.includes('?') ? '&' : '?'}fake_paid=1`, status: 'open' as const, payment_intent_id: null, amount_cents: input.amount_cents, metadata: input.metadata, success_url: success };
      this.checkouts.set(id, s);
      return { id, url: s.url, status: s.status, payment_intent_id: null };
    });
  }

  /** What paying on the Stripe page does: a captured payment with the session's metadata. */
  completeCheckout(id: string): IntentResult {
    const s = this.checkouts.get(id);
    if (!s) throw new GatewayError('No such session', 'resource_missing', 404);
    if (s.payment_intent_id) return strip(this.mustGet(s.payment_intent_id));
    if (s.status !== 'open') throw new GatewayError('Session expired', 'checkout_expired', 409);
    const pi = `pi_fake_${randomUUID().slice(0, 12)}`;
    const intent = { id: pi, status: 'captured' as const, amount_cents: s.amount_cents, captured_cents: s.amount_cents, charge_id: `ch_fake_${pi.slice(8)}`, client_secret: null, failure_code: null, metadata: s.metadata, capture_method: 'automatic' as const };
    this.intents.set(pi, intent);
    this.bookCharge(intent);
    Object.assign(s, { status: 'complete', payment_intent_id: pi });
    return strip(intent);
  }

  async getCheckout(id: string): Promise<CheckoutSession> {
    const s = this.checkouts.get(id);
    if (!s) throw new GatewayError('No such session', 'resource_missing', 404);
    return { id: s.id, url: s.url, status: s.status, payment_intent_id: s.payment_intent_id };
  }

  async expireCheckout(id: string) {
    const s = this.checkouts.get(id);
    if (s && s.status === 'open') s.status = 'expired';
  }

  /** Test webhooks: the body is a GatewayEvent as JSON, and the signature must be "fake" ("fake-parcel"...). */
  parseWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent {
    if (signature !== this.signature) throw new GatewayError('Bad webhook signature', 'bad_signature', 400);
    return JSON.parse(rawBody.toString('utf8')) as GatewayEvent;
  }

  private mustGet(id: string) {
    const i = this.intents.get(id);
    if (!i) throw new GatewayError('No such payment', 'resource_missing', 404);
    return i;
  }
}

function strip(i: IntentResult & { capture_method?: unknown }): IntentResult {
  const { capture_method: _c, ...rest } = i;
  return { ...rest };
}
