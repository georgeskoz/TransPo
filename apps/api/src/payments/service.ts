import type pg from 'pg';
import { driverShare, fareTaxes, feeTaxOn, finalCharge, isQuebec, isTaxRemitter, meterHoldCents, resolveTaxRemitter, reversalFor, type MarketSettings, type Quote, type TaxRemitter, type TaxRules } from '@transpo/pricing';
import { GatewayError, type GatewayEvent, type IntentResult, type PaymentGateway, type PayoutAccountStatus, type StripeAccountKey } from './gateway';
import { buildReceipt } from './receipts';
import { promoDiscount } from '../promos';

export interface TripRow {
  id: string;
  service_type: 'taxi' | 'parcel';
  status: string;
  customer_id: string;
  driver_id: string | null;
  quote: Quote;
  final_quote: Quote | null;
  charged_cents: number | null;
  promo_code_id?: string | null;
  promo_discount_cents?: number | null;
}

/** Final pricing inputs for a trip, recomputed from its stored tariff and tax rules. */
export interface TripPricing {
  rules: TaxRules;
  /** The meter for the distance actually driven, priced like the quote (null without a reading). */
  metered: Quote | null;
}

export interface MeterReading { distance_m: number; wait_seconds: number }

/** What staff see about each Stripe account in admin Paramètres (never a key). */
export interface StripeAccountSettings {
  /** Who owns it, e.g. the company name (STRIPE_ACCOUNT_LABEL / STRIPE_PARCEL_ACCOUNT_LABEL). */
  label?: string | null;
  webhook_secret_set?: boolean;
  connect_webhook_secret_set?: boolean;
  /** Apple merchant id whose certificate is uploaded to this account; null = no Apple Pay in the rider app. */
  apple_pay_merchant_id?: string | null;
}

export interface PaymentsConfig {
  /** The main Stripe account: taxi rides, and deliveries too unless parcelGateway is set. */
  gateway: PaymentGateway;
  /** A separate Stripe account for parcel deliveries (STRIPE_PARCEL_*). null = deliveries use `gateway`. */
  parcelGateway?: PaymentGateway | null;
  accountSettings?: Partial<Record<StripeAccountKey, StripeAccountSettings>>;
  /** Who files the sales tax on fares; see TaxRemitter. */
  taxRemitter: TaxRemitter;
  /**
   * The same for trips that start in Quebec. Default 'driver' (licensed taxis dispatched by a
   * répartiteur file their own GST/QST); 'agent' for a répondant under agreement with Revenu Québec.
   */
  quebecTaxRemitter?: TaxRemitter;
  /** Where Stripe sends drivers back to after onboarding (deep link or web page). */
  driverReturnUrl: string;
  driverRefreshUrl: string;
  platform: { name: string; gst_hst_number: string | null; qst_number: string | null };
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /** Called once a receipt exists / a refund went through (Quebec mandatory billing hooks in). */
  afterReceipt?: (tripId: string) => Promise<void>;
  afterRefund?: (tripId: string, refundId: string) => Promise<void>;
  /** Market settings a trip was booked under (brand and operator on the receipt, GST/QST mode). */
  marketFor?: (marketSettingId: string) => Promise<MarketSettings | null>;
  /** Market settings in force where a driver is based (their GST/QST mode in the driver app). */
  marketForDriver?: (driverId: string) => Promise<MarketSettings | null>;
  /** Extra fields shown with a receipt when it is read (Revenu Québec transaction details). */
  receiptExtras?: (tripId: string) => Promise<Record<string, unknown> | null>;
}

export class PaymentError extends Error {
  constructor(readonly code: string, readonly status: number, readonly extra: Record<string, unknown> = {}) { super(code); }
}

/**
 * Money flows for trips:
 *  booking   -> a hold on the rider's default card: parcels the upfront price (+ tip);
 *               taxis the estimate with room for traffic (meterHoldCents), since they pay the meter
 *  drop-off  -> capture the final price (taxi: the checked meter; parcel: the upfront price);
 *               a taxi meter above the hold is charged as a second payment ('fare_extra')
 *               -> receipt -> transfer the driver's share to their Stripe account
 *  cancel    -> release the hold
 *  refunds   -> back to the card, optionally taking the driver's share back proportionally
 * Every Stripe call carries an idempotency key, so retries never double-charge or double-pay.
 */
export class PaymentsService {
  /** The main Stripe account (taxi). */
  readonly gateway: PaymentGateway;
  private gateways = new Map<StripeAccountKey, PaymentGateway>();
  constructor(private db: pg.Pool, private cfg: PaymentsConfig, private pricing: (trip: TripRow, meter: MeterReading | null) => Promise<TripPricing>) {
    this.gateway = cfg.gateway;
    this.gateways.set('taxi', cfg.gateway);
    if (cfg.parcelGateway && cfg.parcelGateway !== cfg.gateway) this.gateways.set('parcel', cfg.parcelGateway);
  }

  // ------------------------------------------------------------------ Stripe accounts
  /** The Stripe accounts in use: ['taxi'] (one account for everything) or ['taxi', 'parcel']. */
  get accounts(): StripeAccountKey[] { return [...this.gateways.keys()]; }

  /** The account a service is paid through: deliveries use the parcel account when there is one. */
  accountFor(service: 'taxi' | 'parcel'): StripeAccountKey {
    return service === 'parcel' && this.gateways.has('parcel') ? 'parcel' : 'taxi';
  }

  /** The gateway of an account; an account that isn't set up falls back to the main one. */
  gatewayFor(account: StripeAccountKey | null | undefined): PaymentGateway {
    return this.gateways.get(account ?? 'taxi') ?? this.gateway;
  }

  /** Normalises an account asked for by an app or staff: unknown or not set up = the main account. */
  account(a: unknown): StripeAccountKey {
    return a === 'parcel' && this.gateways.has('parcel') ? 'parcel' : 'taxi';
  }

  /** Public facts about each account (no secrets): which services it takes, its publishable key, its label. */
  accountInfo() {
    return this.accounts.map((key) => ({
      key,
      services: (key === 'taxi' ? (this.gateways.has('parcel') ? ['taxi'] : ['taxi', 'parcel']) : ['parcel']) as ('taxi' | 'parcel')[],
      provider: this.gatewayFor(key).name,
      publishable_key: this.gatewayFor(key).publishableKey,
      label: this.cfg.accountSettings?.[key]?.label ?? null,
      /** The rider app offers Apple Pay when saving a card. */
      apple_pay: !!this.cfg.accountSettings?.[key]?.apple_pay_merchant_id,
    }));
  }

  /** Staff view (admin Paramètres): each account, what Stripe says it is, and whether its webhooks are set. */
  async accountsForStaff() {
    return Promise.all(this.accountInfo().map(async (a) => {
      const g = this.gatewayFor(a.key);
      let stripe: Awaited<ReturnType<NonNullable<PaymentGateway['describeAccount']>>> | null = null;
      let error: string | null = null;
      try { stripe = g.describeAccount ? await g.describeAccount() : null; } catch (e) { error = (e as Error).message; }
      const st = this.cfg.accountSettings?.[a.key];
      return {
        ...a, publishable_key_set: !!a.publishable_key, publishable_key: undefined,
        mode: g.name === 'fake' ? 'fake' : a.publishable_key?.startsWith('pk_live_') || stripe?.livemode ? 'live' : 'test',
        stripe_account_id: stripe?.id ?? null, stripe_name: stripe?.name ?? null, stripe_email: stripe?.email ?? null,
        webhook_secret_set: st?.webhook_secret_set ?? null, connect_webhook_secret_set: st?.connect_webhook_secret_set ?? null,
        error,
      };
    }));
  }

  /**
   * Verifies a webhook against each account's signing secrets and decodes it. Both accounts may
   * send to the same URL: the secret that verifies it tells which account it came from.
   */
  parseWebhook(rawBody: Buffer, signature: string | undefined): { account: StripeAccountKey; event: GatewayEvent } {
    const errors: unknown[] = [];
    for (const [account, g] of this.gateways) {
      try { return { account, event: g.parseWebhook(rawBody, signature) }; } catch (e) { errors.push(e); }
    }
    const code = (e: unknown) => (e instanceof GatewayError ? e.code : null);
    // Something other than a wrong signature (should not happen): surface it.
    const odd = errors.find((e) => code(e) !== 'bad_signature' && code(e) !== 'webhook_not_configured');
    if (odd) throw odd;
    // No account has a webhook secret at all: say so (500), else it is a forged or unknown signature.
    if (errors.length && errors.every((e) => code(e) === 'webhook_not_configured')) throw errors[0];
    throw new GatewayError('Bad webhook signature', 'bad_signature', 400);
  }

  private log(msg: string, extra?: Record<string, unknown>) { this.cfg.log?.(msg, extra); }

  // ------------------------------------------------------------------ rider cards
  // A rider has one Stripe customer, with its saved cards, in each account (taxi / parcel). With one
  // account, both services share it.
  async customerFor(userId: string, account: StripeAccountKey = 'taxi'): Promise<{ customer_id: string; default_payment_method_id: string | null }> {
    account = this.account(account);
    const hit = (await this.db.query(
      `SELECT stripe_customer_id, default_payment_method_id FROM payment_customers WHERE user_id = $1 AND stripe_account = $2`, [userId, account])).rows[0];
    if (hit) return { customer_id: hit.stripe_customer_id, default_payment_method_id: hit.default_payment_method_id };
    const u = (await this.db.query(`SELECT email, phone_e164, full_name FROM users WHERE id = $1`, [userId])).rows[0];
    const id = await this.gatewayFor(account).createCustomer({ user_id: userId, email: u?.email, phone: u?.phone_e164, name: u?.full_name });
    await this.db.query(
      `INSERT INTO payment_customers (user_id, stripe_account, stripe_customer_id) VALUES ($1, $2, $3) ON CONFLICT (user_id, stripe_account) DO NOTHING`,
      [userId, account, id]);
    return this.customerFor(userId, account);
  }

  async startCardSetup(userId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const g = this.gatewayFor(account);
    const c = await this.customerFor(userId, account);
    const s = await g.startCardSetup(c.customer_id);
    return { provider: g.name, publishable_key: g.publishableKey, stripe_account: account, apple_pay_merchant_id: this.cfg.accountSettings?.[account]?.apple_pay_merchant_id ?? null, customer_id: c.customer_id, ...s };
  }

  async listCards(userId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const c = await this.customerFor(userId, account);
    const cards = await this.gatewayFor(account).listCards(c.customer_id);
    // The default is the one picked last, else the most recently added card.
    const def = cards.find((x) => x.id === c.default_payment_method_id)?.id ?? cards.at(-1)?.id ?? null;
    return cards.map((x) => ({ ...x, is_default: x.id === def }));
  }

  async setDefaultCard(userId: string, paymentMethodId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const cards = await this.listCards(userId, account);
    if (!cards.some((c) => c.id === paymentMethodId)) throw new PaymentError('card_not_found', 404);
    await this.db.query(`UPDATE payment_customers SET default_payment_method_id = $3 WHERE user_id = $1 AND stripe_account = $2`, [userId, account, paymentMethodId]);
  }

  async removeCard(userId: string, paymentMethodId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const c = await this.customerFor(userId, account);
    await this.gatewayFor(account).removeCard(c.customer_id, paymentMethodId);
    await this.db.query(
      `UPDATE payment_customers SET default_payment_method_id = NULL WHERE user_id = $1 AND stripe_account = $2 AND default_payment_method_id = $3`,
      [userId, account, paymentMethodId]);
  }

  /**
   * The card a booking will be charged to, in the account that takes the service; throws 402
   * no_payment_method (with stripe_account, so the app opens the right card form) when there is none.
   */
  async defaultCard(userId: string, account: StripeAccountKey = 'taxi'): Promise<{ customer_id: string; payment_method_id: string; stripe_account: StripeAccountKey }> {
    account = this.account(account);
    const c = await this.customerFor(userId, account);
    const def = (await this.listCards(userId, account)).find((x) => x.is_default);
    if (!def) throw new PaymentError('no_payment_method', 402, { stripe_account: account });
    return { customer_id: c.customer_id, payment_method_id: def.id, stripe_account: account };
  }

  // ------------------------------------------------------------------ booking hold
  /**
   * Holds the trip's upfront total on the rider's card. The rider is in the app, so 3-D Secure
   * can be asked for: the result then carries a client_secret and dispatch waits for confirmTrip.
   */
  async authorizeTrip(tripId: string, card: { customer_id: string; payment_method_id: string; stripe_account?: StripeAccountKey }) {
    const trip = await this.trip(tripId);
    const account = this.accountFor(trip.service_type);
    if (card.stripe_account && card.stripe_account !== account) throw new PaymentError('no_payment_method', 402, { stripe_account: account });
    const amount = holdCents(trip);
    const pay = (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents, stripe_account) VALUES ($1, 'fare', $2, $3)
       ON CONFLICT (trip_id, kind) DO UPDATE SET updated_at = now() RETURNING id`, [tripId, amount, account])).rows[0];
    const intent = await this.gatewayFor(account).authorize({
      customer_id: card.customer_id,
      payment_method_id: card.payment_method_id,
      amount_cents: amount,
      description: `TransPo ${trip.service_type === 'taxi' ? 'ride' : 'delivery'} ${tripId.slice(0, 8)}`,
      metadata: { trip_id: tripId, payment_id: pay.id, kind: 'fare' },
      idempotency_key: `authorize:${pay.id}`,
      off_session: false,
    });
    await this.applyIntent(pay.id, intent);
    return this.paymentView(intent, account);
  }

  /** After 3-D Secure in the app: re-reads the hold. Returns true when dispatch may start. */
  async confirmTrip(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_payment_intent_id) throw new PaymentError('payment_not_found', 404);
    const intent = await this.gatewayFor(pay.stripe_account).getIntent(pay.stripe_payment_intent_id);
    await this.applyIntent(pay.id, intent);
    return this.paymentView(intent, pay.stripe_account);
  }

  /** Releases the hold when a trip is cancelled or nobody took it. Safe to call more than once. */
  async releaseTrip(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_payment_intent_id || !['authorized', 'requires_action', 'pending'].includes(pay.status)) return;
    try {
      const intent = await this.gatewayFor(pay.stripe_account).cancel(pay.stripe_payment_intent_id, `cancel:${pay.id}`);
      await this.applyIntent(pay.id, intent);
    } catch (e) {
      this.log('payments: could not release hold', { trip_id: tripId, error: (e as Error).message });
    }
  }

  // ------------------------------------------------------------------ drop-off
  /**
   * Charges the final price, issues the receipt and pays the driver. Called once the trip is
   * completed; repeated calls pick up where an earlier one stopped.
   */
  async settleTrip(tripId: string, meter: MeterReading | null) {
    let trip = await this.trip(tripId);
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_payment_intent_id) return { status: 'no_payment' as const };

    let rules: TaxRules | null = null;
    if (pay.status === 'authorized') {
      const p = await this.pricing(trip, meter);
      rules = p.rules;
      const f = finalCharge(trip.service_type, trip.quote, p.metered);
      // Promo code: the discount comes off what the rider pays, never more than TransPo's fee on the ride.
      const discount = await this.promoDiscountFor(tripId, f.amount_cents, f.quote.driver_payout.platform_fee_cents);
      const owed = f.amount_cents - discount;
      // charged_cents = what the rider owes; the hold covers it, or the rest is a second charge.
      // platform_fee_cents = TransPo's fee on the price actually charged (the meter for taxis).
      await this.db.query(`UPDATE trips SET final_quote = $2, charged_cents = $3, platform_fee_cents = $4, promo_discount_cents = $5 WHERE id = $1`,
        [tripId, { ...f.quote, fare_basis: f.basis }, owed, f.quote.driver_payout.platform_fee_cents, trip.promo_code_id ? discount : null]);
      const amount = Math.min(owed, pay.authorized_cents);
      try {
        const intent = await this.gatewayFor(pay.stripe_account).capture(pay.stripe_payment_intent_id, amount, `capture:${pay.id}`);
        await this.applyIntent(pay.id, intent);
      } catch (e) {
        this.log('payments: capture failed', { trip_id: tripId, error: (e as Error).message });
        // The hold may have expired (7 days) or been cancelled: re-sync, the admin queue shows it.
        await this.applyIntent(pay.id, await this.gatewayFor(pay.stripe_account).getIntent(pay.stripe_payment_intent_id));
        return { status: 'capture_failed' as const };
      }
      trip = await this.trip(tripId);
    }
    const fresh = await this.payment(tripId, 'fare');
    if (fresh.status !== 'captured') return { status: fresh.status as string };

    // Meter above the hold: charge the difference to the same card, off-session.
    const owedExtra = Math.max(0, (trip.charged_cents ?? 0) - fresh.captured_cents);
    const extra = owedExtra > 0 ? await this.chargeExtra(trip, owedExtra, fresh.stripe_account) : null;

    await this.issueReceipt(tripId);
    if (trip.driver_id) {
      rules ??= (await this.pricing(trip, null)).rules;
      const final = trip.final_quote ?? trip.quote;
      const remitter = await this.remitterFor(tripId);
      const msId = (await this.db.query(`SELECT market_setting_id FROM trips WHERE id = $1`, [tripId])).rows[0]?.market_setting_id;
      const market = msId && this.cfg.marketFor ? await this.cfg.marketFor(msId) : null;
      // GST/QST on TransPo's fee, taken from the driver's share (on unless the market turns it off).
      // A promo discount is paid by TransPo out of its fee: the driver's share doesn't change.
      const share = driverShare(final, rules, remitter, { feeTax: feeTaxOn(market) });
      // GST/QST on the fare, kept with the transfer for the drivers' tax statements (Quebec agent model).
      const ft = fareTaxes(final, rules);
      const breakdown = { ...share, tax_remitter: remitter, platform_fee_cents: final.driver_payout.platform_fee_cents, platform_fee_tax_cents: share.platform_fee_tax_cents, platform_fee_taxes: share.platform_fee_taxes, fare_gst_cents: ft.gst_cents, fare_qst_cents: ft.qst_cents };
      // A transfer can't exceed the charge it is paid from: the part above the hold comes from the extra charge.
      const fromFare = Math.min(share.amount_cents, fresh.captured_cents);
      await this.queueTransfer(fresh.id, tripId, trip.driver_id, fromFare, breakdown);
      if (fromFare < share.amount_cents && extra?.status === 'captured') {
        await this.queueTransfer(extra.id, tripId, trip.driver_id, share.amount_cents - fromFare, { part_of: 'fare', amount_cents: share.amount_cents - fromFare });
      } else if (fromFare < share.amount_cents) {
        this.log('payments: driver share above the captured hold is unpaid until the extra charge succeeds', { trip_id: tripId, unpaid_cents: share.amount_cents - fromFare });
      }
    }
    return { status: 'captured' as const, charged_cents: fresh.captured_cents + (extra?.status === 'captured' ? extra.captured_cents : 0), ...(extra ? { extra_status: extra.status } : {}) };
  }

  /**
   * Taxi ride paid in cash to the driver: the card hold is released, the fare is the meter, the
   * receipt says cash, and no transfer is made. TransPo's part of that cash is kept on the trip
   * (cash_due_cents) and comes off the driver's next card payouts. No in-app tip (the receipt's
   * tip_allowed is false: nothing was captured).
   */
  async settleCash(tripId: string, meter: MeterReading | null, collectedCents?: number) {
    await this.releaseTrip(tripId);
    const trip = await this.trip(tripId);
    const p = await this.pricing(trip, meter);
    const f = finalCharge(trip.service_type, trip.quote, p.metered);
    await this.db.query(
      `UPDATE trips SET final_quote = $2, charged_cents = $3, platform_fee_cents = $4, payment_method = 'cash', cash_collected_cents = $5 WHERE id = $1`,
      [tripId, { ...f.quote, fare_basis: f.basis }, f.amount_cents, f.quote.driver_payout.platform_fee_cents, collectedCents ?? f.amount_cents]);
    await this.issueReceipt(tripId);
    await this.recordCashDue(tripId);
    return { status: 'cash' as const, charged_cents: f.amount_cents };
  }

  /**
   * Cash ride: the driver holds the whole fare, but only their share of it is theirs. The rest (TransPo's
   * fee and the tax on it, the regulatory fee, the fare's taxes when TransPo files them) is due to TransPo.
   */
  private async recordCashDue(tripId: string) {
    const trip = await this.trip(tripId);
    if (!trip.driver_id || !trip.final_quote || trip.charged_cents == null) return;
    const { rules } = await this.pricing(trip, null);
    const remitter = await this.remitterFor(tripId);
    const msId = (await this.db.query(`SELECT market_setting_id FROM trips WHERE id = $1`, [tripId])).rows[0]?.market_setting_id;
    const market = msId && this.cfg.marketFor ? await this.cfg.marketFor(msId) : null;
    const share = driverShare(trip.final_quote, rules, remitter, { feeTax: feeTaxOn(market) });
    const ft = fareTaxes(trip.final_quote, rules);
    await this.db.query(`UPDATE trips SET cash_due_cents = $2, cash_breakdown = $3 WHERE id = $1`,
      [tripId, Math.max(0, trip.charged_cents - share.amount_cents), {
        ...share, tax_remitter: remitter, platform_fee_cents: trip.final_quote.driver_payout.platform_fee_cents, fare_gst_cents: ft.gst_cents, fare_qst_cents: ft.qst_cents,
      }]);
  }

  /** TransPo's part of the cash this driver collected, not yet taken from a payout. */
  private async cashDue(driverId: string, db: Pick<pg.Pool, 'query'> = this.db): Promise<number> {
    return (await db.query(
      `SELECT GREATEST(0, (SELECT COALESCE(SUM(cash_due_cents), 0) FROM trips WHERE driver_id = $1 AND payment_method = 'cash')
                        - (SELECT COALESCE(SUM(cash_offset_cents), 0) FROM driver_transfers WHERE driver_id = $1))::int AS cents`, [driverId])).rows[0].cents;
  }

  /**
   * Ride billed to a company account (monthly invoice): no card, the fare is the meter (parcels: the
   * upfront price) with GST/QST, the receipt says invoice, no in-app tip. The driver's share (fare less
   * TransPo's fee and the tax on it) is kept on the trip as owed to the driver (invoice_driver_cents).
   */
  async settleInvoice(tripId: string, meter: MeterReading | null) {
    const trip = await this.trip(tripId);
    const p = await this.pricing(trip, meter);
    const f = finalCharge(trip.service_type, trip.quote, p.metered);
    const final = f.quote;
    const msId = (await this.db.query(`SELECT market_setting_id FROM trips WHERE id = $1`, [tripId])).rows[0]?.market_setting_id;
    const market = msId && this.cfg.marketFor ? await this.cfg.marketFor(msId) : null;
    const remitter = await this.remitterFor(tripId);
    const share = trip.driver_id ? driverShare(final, p.rules, remitter, { feeTax: feeTaxOn(market) }).amount_cents : null;
    await this.db.query(
      `UPDATE trips SET final_quote = $2, charged_cents = $3, platform_fee_cents = $4, payment_method = 'invoice', invoice_driver_cents = $5 WHERE id = $1`,
      [tripId, { ...final, fare_basis: f.basis }, f.amount_cents, final.driver_payout.platform_fee_cents, share]);
    await this.issueReceipt(tripId);
    return { status: 'invoice' as const, charged_cents: f.amount_cents };
  }

  /** The trip's promo discount on this final amount (0 without a code). See promos.ts. */
  private async promoDiscountFor(tripId: string, totalCents: number, feeCents: number): Promise<number> {
    const p = (await this.db.query(
      `SELECT p.kind, p.value, p.max_discount_cents FROM trips t JOIN promo_codes p ON p.id = t.promo_code_id WHERE t.id = $1`, [tripId])).rows[0];
    return p ? promoDiscount(p, totalCents, feeCents) : 0;
  }

  /** The part of a metered fare above the card hold, charged once to the rider's default card. */
  private async chargeExtra(trip: TripRow, amountCents: number, account: StripeAccountKey) {
    const existing = await this.payment(trip.id, 'fare_extra');
    if (existing && ['captured', 'pending'].includes(existing.status)) return existing;
    if (existing?.status === 'failed') return existing; // staff retry it from the portal; never charge twice on our own
    const pay = existing ?? (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents, stripe_account) VALUES ($1, 'fare_extra', $2, $3) ON CONFLICT (trip_id, kind) DO UPDATE SET updated_at = now() RETURNING *`,
      [trip.id, amountCents, account])).rows[0];
    try {
      const { customer_id, payment_method_id } = await this.defaultCard(trip.customer_id, account);
      const intent = await this.gatewayFor(account).authorize({
        customer_id, payment_method_id, amount_cents: amountCents, capture: true, off_session: true,
        description: `TransPo ride ${trip.id.slice(0, 8)} (meter above the hold)`,
        metadata: { trip_id: trip.id, payment_id: pay.id, kind: 'fare_extra' },
        idempotency_key: `fare_extra:${pay.id}`,
      });
      await this.applyIntent(pay.id, intent);
    } catch (e) {
      this.log('payments: extra meter charge failed', { trip_id: trip.id, amount_cents: amountCents, error: (e as Error).message });
      await this.db.query(`UPDATE payments SET status = 'failed', failure_code = $2, updated_at = now() WHERE id = $1`, [pay.id, (e as { code?: string }).code ?? 'charge_failed']);
    }
    return this.payment(trip.id, 'fare_extra');
  }

  // ------------------------------------------------------------------ tips after the trip
  async tip(tripId: string, userId: string, amountCents: number) {
    const trip = await this.trip(tripId);
    if (trip.customer_id !== userId) throw new PaymentError('trip_not_found', 404);
    if (trip.status !== 'completed' || !trip.driver_id) throw new PaymentError('trip_not_completed', 409);
    if (await this.payment(tripId, 'tip')) throw new PaymentError('already_tipped', 409);
    // In-app tips only on rides whose fare was paid in the app (card, Apple Pay or Google Pay),
    // once the final meter fare is charged; a ride paid in cash has no in-app tip.
    const fare = await this.payment(tripId, 'fare');
    if (fare?.status !== 'captured') throw new PaymentError('tip_needs_card_payment', 409);
    // The tip goes through the same Stripe account as the fare.
    const account: StripeAccountKey = fare.stripe_account;
    const { customer_id, payment_method_id } = await this.defaultCard(userId, account);
    const pay = (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents, stripe_account) VALUES ($1, 'tip', $2, $3) ON CONFLICT (trip_id, kind) DO NOTHING RETURNING id`,
      [tripId, amountCents, account])).rows[0];
    if (!pay) throw new PaymentError('already_tipped', 409);
    const intent = await this.gatewayFor(account).authorize({
      customer_id, payment_method_id, amount_cents: amountCents, capture: true, off_session: false,
      description: `TransPo tip ${tripId.slice(0, 8)}`, metadata: { trip_id: tripId, payment_id: pay.id, kind: 'tip' },
      idempotency_key: `tip:${pay.id}`,
    });
    await this.applyIntent(pay.id, intent);
    if (intent.status === 'captured') {
      // Voluntary tips are not taxable and go to the driver in full.
      await this.queueTransfer(pay.id, tripId, trip.driver_id, amountCents, { net_cents: 0, tax_cents: 0, tip_cents: amountCents, amount_cents: amountCents });
    }
    return this.paymentView(intent, account);
  }

  // ------------------------------------------------------------------ street hails (no account)
  /**
   * Street hail drop-off: the meter sets the fare. Cash: the driver took it, the receipt says cash.
   * Otherwise the fare waits for the passenger to pay on the pay page (card, Apple Pay, Google Pay,
   * optional tip): see startStreetHailCheckout. TransPo's fee is recorded either way.
   */
  async settleStreetHail(tripId: string, meter: MeterReading | null, cash?: { collected_cents?: number }) {
    const trip = await this.trip(tripId);
    const p = await this.pricing(trip, meter);
    const f = finalCharge('taxi', trip.quote, p.metered);
    await this.db.query(`UPDATE trips SET final_quote = $2, charged_cents = $3, platform_fee_cents = $4 WHERE id = $1 AND payment_method IS NULL`,
      [tripId, { ...f.quote, fare_basis: f.basis }, f.amount_cents, f.quote.driver_payout.platform_fee_cents]);
    if (cash) return this.streetHailCash(tripId, cash.collected_cents);
    return { status: 'awaiting_payment' as const, charged_cents: f.amount_cents };
  }

  /** The passenger paid the driver in cash after all (or from the start). Refused once paid by card. */
  async streetHailCash(tripId: string, collectedCents?: number) {
    const pay = await this.payment(tripId, 'fare');
    if (pay?.stripe_checkout_session_id && pay.status !== 'captured') await this.gatewayFor(pay.stripe_account).expireCheckout?.(pay.stripe_checkout_session_id);
    if (pay?.stripe_checkout_session_id && pay.status !== 'captured') await this.syncStreetHailPayment(tripId); // paid in the meantime?
    if ((await this.payment(tripId, 'fare'))?.status === 'captured') throw new PaymentError('already_paid', 409);
    const t = (await this.db.query(
      `UPDATE trips SET payment_method = 'cash', cash_collected_cents = COALESCE($2, charged_cents)
        WHERE id = $1 AND street_hail AND status = 'completed' AND (payment_method IS NULL OR payment_method = 'cash') RETURNING charged_cents`,
      [tripId, collectedCents ?? null])).rows[0];
    if (!t) throw new PaymentError('trip_changed', 409);
    await this.issueReceipt(tripId);
    await this.recordCashDue(tripId);
    return { status: 'cash' as const, charged_cents: t.charged_cents as number };
  }

  /**
   * The pay page: opens Stripe's payment page for the fare plus the tip the passenger picked. A new
   * attempt (another tip, back button) closes the previous page first, so it can't be paid twice.
   */
  async startStreetHailCheckout(tripId: string, tipCents: number, urls: { success_url: string; cancel_url: string }, locale: 'fr' | 'en') {
    const t = (await this.db.query(`SELECT street_hail, status, payment_method, charged_cents FROM trips WHERE id = $1`, [tripId])).rows[0];
    if (!t?.street_hail) throw new PaymentError('trip_not_found', 404);
    if (t.payment_method === 'cash') throw new PaymentError('paid_cash', 409);
    if (t.status !== 'completed' || t.charged_cents == null) throw new PaymentError('trip_not_completed', 409);
    let pay = await this.payment(tripId, 'fare');
    if (pay?.status === 'captured' || t.payment_method === 'card') throw new PaymentError('already_paid', 409);
    const account = this.accountFor('taxi');
    const g = this.gatewayFor(account);
    if (!g.createCheckout) throw new PaymentError('card_payment_unavailable', 501);
    if (pay?.stripe_checkout_session_id) {
      await g.expireCheckout?.(pay.stripe_checkout_session_id);
      await this.syncStreetHailPayment(tripId);
      if ((await this.payment(tripId, 'fare'))?.status === 'captured') throw new PaymentError('already_paid', 409);
    }
    const amount = t.charged_cents + tipCents;
    pay = (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents, stripe_account, checkout_tip_cents) VALUES ($1, 'fare', $2, $3, $4)
       ON CONFLICT (trip_id, kind) DO UPDATE SET authorized_cents = $2, checkout_tip_cents = $4, status = 'pending', stripe_checkout_session_id = NULL,
                     stripe_payment_intent_id = NULL, failure_code = NULL, updated_at = now()
       RETURNING *`, [tripId, amount, account, tipCents])).rows[0];
    const fr = locale !== 'en';
    const session = await g.createCheckout({
      amount_cents: amount,
      lines: [
        { name: fr ? `Course en taxi (compteur, taxes incluses)` : `Taxi ride (meter, taxes included)`, amount_cents: t.charged_cents },
        { name: fr ? 'Pourboire' : 'Tip', amount_cents: tipCents },
      ],
      description: `TransPo ride ${tripId.slice(0, 8)}`,
      metadata: { trip_id: tripId, payment_id: pay.id, kind: 'fare', street_hail: '1' },
      success_url: urls.success_url, cancel_url: urls.cancel_url, locale,
      idempotency_key: `checkout:${pay.id}:${amount}:${Date.now()}`,
    });
    await this.db.query(`UPDATE payments SET stripe_checkout_session_id = $2 WHERE id = $1`, [pay.id, session.id]);
    return { url: session.url, amount_cents: amount };
  }

  /** Reads the pay page's outcome from Stripe (the webhook may not have arrived yet) and finishes the trip. */
  async syncStreetHailPayment(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_checkout_session_id) return null;
    const g = this.gatewayFor(pay.stripe_account);
    if (pay.status !== 'captured' && g.getCheckout) {
      const s = await g.getCheckout(pay.stripe_checkout_session_id).catch(() => null);
      if (s?.payment_intent_id) await this.applyIntent(pay.id, await g.getIntent(s.payment_intent_id));
    }
    return this.finishStreetHail(tripId);
  }

  /**
   * Paid on the pay page: the tip goes on the final price, the receipt is issued, and the driver is
   * paid their share plus the whole tip. Safe to run more than once (webhook and page both call it).
   */
  async finishStreetHail(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (pay?.status !== 'captured') return { status: (pay?.status ?? 'awaiting_payment') as string };
    const row = (await this.db.query(`SELECT final_quote, charged_cents FROM trips WHERE id = $1 AND street_hail AND payment_method IS NULL`, [tripId])).rows[0];
    if (row?.final_quote) {
      const tip = Math.max(0, pay.captured_cents - row.charged_cents);
      const fq = row.final_quote as Quote;
      const q = { ...fq, tip_cents: tip, total_cents: fq.total_before_tip_cents + tip,
        driver_payout: { ...fq.driver_payout, net_to_driver_cents: fq.driver_payout.net_to_driver_cents - fq.tip_cents + tip } };
      await this.db.query(
        `UPDATE trips SET payment_method = 'card', final_quote = $2, tip_cents = $3, charged_cents = $4 WHERE id = $1 AND payment_method IS NULL`,
        [tripId, q, tip, pay.captured_cents]);
    }
    await this.issueReceipt(tripId);
    const trip = await this.trip(tripId);
    if (trip.driver_id && trip.final_quote) {
      const rules = (await this.pricing(trip, null)).rules;
      const remitter = await this.remitterFor(tripId);
      const msId = (await this.db.query(`SELECT market_setting_id FROM trips WHERE id = $1`, [tripId])).rows[0]?.market_setting_id;
      const market = msId && this.cfg.marketFor ? await this.cfg.marketFor(msId) : null;
      const share = driverShare(trip.final_quote, rules, remitter, { feeTax: feeTaxOn(market) });
      const ft = fareTaxes(trip.final_quote, rules);
      await this.queueTransfer(pay.id, tripId, trip.driver_id, Math.min(share.amount_cents, pay.captured_cents), {
        ...share, tax_remitter: remitter, platform_fee_cents: trip.final_quote.driver_payout.platform_fee_cents,
        fare_gst_cents: ft.gst_cents, fare_qst_cents: ft.qst_cents, street_hail: true,
      });
    }
    return { status: 'paid' as const, charged_cents: pay.captured_cents as number };
  }

  // ------------------------------------------------------------------ refunds (staff)
  async refund(input: { trip_id: string; kind: 'fare' | 'fare_extra' | 'tip'; amount_cents?: number; reason: string; reverse_driver: boolean; staff_user_id: string }) {
    const pay = await this.payment(input.trip_id, input.kind);
    if (!pay || pay.status !== 'captured') throw new PaymentError('nothing_to_refund', 409);
    const left = pay.captured_cents - pay.refunded_cents;
    const amount = input.amount_cents ?? left;
    if (amount <= 0 || amount > left) throw new PaymentError('refund_exceeds_charge', 400, { refundable_cents: left });

    const tr = (await this.db.query(`SELECT * FROM driver_transfers WHERE payment_id = $1`, [pay.id])).rows[0];
    const reversal = input.reverse_driver && tr ? reversalFor(amount, pay.captured_cents, tr.amount_cents, tr.reversed_cents) : 0;

    const row = (await this.db.query(
      `INSERT INTO refunds (payment_id, trip_id, amount_cents, reversal_cents, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [pay.id, input.trip_id, amount, reversal, input.reason, input.staff_user_id])).rows[0];
    let status: 'succeeded' | 'pending' | 'failed';
    try {
      const r = await this.gatewayFor(pay.stripe_account).refund({
        payment_intent_id: pay.stripe_payment_intent_id, amount_cents: amount, reason: input.reason,
        metadata: { trip_id: input.trip_id, refund_id: row.id }, idempotency_key: `refund:${row.id}`,
      });
      status = r.status;
      await this.db.query(`UPDATE refunds SET stripe_refund_id = $2, status = $3 WHERE id = $1`, [row.id, r.id, status]);
    } catch (e) {
      await this.db.query(`UPDATE refunds SET status = 'failed' WHERE id = $1`, [row.id]);
      throw e;
    }
    if (status !== 'failed') {
      await this.db.query(`UPDATE payments SET refunded_cents = refunded_cents + $2, updated_at = now() WHERE id = $1`, [pay.id, amount]);
    }
    if (status !== 'failed') await this.hook('afterRefund', () => this.cfg.afterRefund?.(input.trip_id, row.id));
    if (reversal > 0 && status !== 'failed') {
      // Stripe only holds what was sent: past that, the part kept for cash rides is undone (the driver owes it again).
      const atStripe = Math.min(reversal, tr.amount_cents - tr.reversed_cents - (tr.cash_offset_cents ?? 0));
      const reopened = reversal - atStripe;
      if (tr.status === 'sent' && atStripe > 0) {
        await this.gatewayFor(pay.stripe_account).reverseTransfer({ transfer_id: tr.stripe_transfer_id, amount_cents: atStripe, idempotency_key: `reversal:${row.id}` });
      }
      // A held transfer is simply reduced before it is ever sent.
      await this.db.query(`UPDATE driver_transfers SET reversed_cents = reversed_cents + $2, cash_offset_cents = cash_offset_cents - $3 WHERE id = $1`, [tr.id, reversal, reopened]);
      if (reopened > 0) await this.db.query(`UPDATE refunds SET cash_reopened_cents = $2 WHERE id = $1`, [row.id, reopened]);
    }
    return { id: row.id, amount_cents: amount, reversal_cents: reversal, status };
  }

  // ------------------------------------------------------------------ driver payouts
  // A driver has a payout (Connect) account on each Stripe account they earn through: rides are paid
  // from the taxi account, deliveries from the parcel account (when there is one).

  /** The accounts a driver earns through: rides (taxi drivers) and deliveries (everyone, when separate). */
  async driverAccounts(driverId: string): Promise<StripeAccountKey[]> {
    if (!this.gateways.has('parcel')) return ['taxi'];
    const d = (await this.db.query(`SELECT driver_class FROM drivers WHERE id = $1`, [driverId])).rows[0];
    const own = (await this.db.query(`SELECT DISTINCT stripe_account FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows.map((r) => r.stripe_account as StripeAccountKey);
    const want = new Set<StripeAccountKey>(own);
    if (d?.driver_class !== 'delivery_only') want.add('taxi');
    want.add('parcel');
    return this.accounts.filter((a) => want.has(a));
  }

  /**
   * Payout status for one account (default: the driver's first one), plus `accounts`: the status of
   * every account the driver earns through, for the driver app to show one setup per account.
   */
  async payoutStatus(driverId: string, account?: StripeAccountKey) {
    const keys = await this.driverAccounts(driverId);
    const all = await Promise.all(keys.map((k) => this.payoutStatusOf(driverId, k)));
    const pick = account ? this.account(account) : keys[0]!;
    const main = all.find((x) => x.stripe_account === pick) ?? await this.payoutStatusOf(driverId, pick);
    return {
      ...main,
      /** TransPo's part of the cash the driver collected, still to come off their next card payouts. */
      cash_due_cents: await this.cashDue(driverId),
      /** Who remits the GST/QST on this driver's fares: 'driver' = paid out to them, they remit it. */
      ...(await this.driverTaxRemitter(driverId)),
      accounts: all,
    };
  }

  private async payoutStatusOf(driverId: string, account: StripeAccountKey) {
    const row = (await this.db.query(`SELECT * FROM driver_payout_accounts WHERE driver_id = $1 AND stripe_account = $2`, [driverId, account])).rows[0];
    const sums = (await this.db.query(
      `SELECT t.status, COALESCE(SUM(t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0)), 0)::int AS cents, COUNT(*)::int AS n
         FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
        WHERE t.driver_id = $1 AND p.stripe_account = $2 GROUP BY t.status`, [driverId, account])).rows;
    const by = (s: string) => sums.find((r) => r.status === s) ?? { cents: 0, n: 0 };
    const info = this.accountInfo().find((a) => a.key === account);
    return {
      stripe_account: account,
      services: info?.services ?? ['taxi', 'parcel'],
      label: info?.label ?? null,
      account: row ? {
        details_submitted: row.details_submitted, payouts_enabled: row.payouts_enabled, transfers_active: row.transfers_active,
        requirements_due: row.requirements_due,
      } : null,
      /** Where the money goes: bank account or debit card (bank/brand + last 4), null = none added yet. */
      destination: row?.payout_destination ?? null,
      ready: !!row?.transfers_active && !!row?.payouts_enabled,
      held_cents: by('held').cents,
      sent_cents: by('sent').cents,
    };
  }

  /** Creates the driver's Stripe account (on the given platform account) if needed and returns a one-time onboarding link. */
  async startOnboarding(driverId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const g = this.gatewayFor(account);
    const find = async () => (await this.db.query(
      `SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1 AND stripe_account = $2`, [driverId, account])).rows[0];
    let row = await find();
    if (!row) {
      const u = (await this.db.query(`SELECT u.email, u.phone_e164 FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = $1`, [driverId])).rows[0];
      const acct = await g.createPayoutAccount({ driver_id: driverId, email: u?.email, phone: u?.phone_e164 });
      await this.db.query(
        `INSERT INTO driver_payout_accounts (driver_id, stripe_account, stripe_account_id) VALUES ($1, $2, $3) ON CONFLICT (driver_id, stripe_account) DO NOTHING`,
        [driverId, account, acct.id]);
      await this.syncAccount(acct);
      row = await find();
    }
    const url = await g.onboardingLink(row.stripe_account_id, { return_url: this.cfg.driverReturnUrl, refresh_url: this.cfg.driverRefreshUrl });
    return { url };
  }

  /** The driver came back from onboarding: refresh their status without waiting for the webhook. */
  async refreshPayoutAccount(driverId: string, account?: StripeAccountKey) {
    const rows = (await this.db.query(
      `SELECT stripe_account, stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1 AND ($2::text IS NULL OR stripe_account = $2)`,
      [driverId, account ? this.account(account) : null])).rows;
    for (const r of rows) await this.syncAccount(await this.gatewayFor(r.stripe_account).getPayoutAccount(r.stripe_account_id));
    return this.payoutStatus(driverId, account);
  }

  async dashboardLink(driverId: string, account: StripeAccountKey = 'taxi') {
    account = this.account(account);
    const row = (await this.db.query(
      `SELECT stripe_account_id, details_submitted FROM driver_payout_accounts WHERE driver_id = $1 AND stripe_account = $2`, [driverId, account])).rows[0];
    if (!row?.details_submitted) throw new PaymentError('payout_setup_not_finished', 409);
    return { url: await this.gatewayFor(account).dashboardLink(row.stripe_account_id) };
  }

  async syncAccount(a: PayoutAccountStatus) {
    const upd = await this.db.query(
      `UPDATE driver_payout_accounts SET details_submitted = $2, payouts_enabled = $3, transfers_active = $4, requirements_due = $5,
              payout_destination = CASE WHEN $6::boolean THEN $7::jsonb ELSE payout_destination END, updated_at = now()
        WHERE stripe_account_id = $1 RETURNING driver_id, stripe_account`,
      // A Stripe event without the external accounts list keeps the destination we already know.
      [a.id, a.details_submitted, a.payouts_enabled, a.transfers_active, a.requirements_due, a.destination !== undefined, a.destination ? JSON.stringify(a.destination) : null]);
    const r = upd.rows[0];
    if (r && a.transfers_active) await this.releaseHeld(r.driver_id, r.stripe_account);
  }

  /** Sends every held transfer for a driver whose account can now receive money (one platform account, or all). */
  async releaseHeld(driverId: string, account?: StripeAccountKey) {
    const held = (await this.db.query(
      `SELECT t.id FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
        WHERE t.driver_id = $1 AND t.status = 'held' AND ($2::text IS NULL OR p.stripe_account = $2) ORDER BY t.created_at`,
      [driverId, account ?? null])).rows;
    for (const h of held) await this.sendTransfer(h.id);
  }

  private async queueTransfer(paymentId: string, tripId: string, driverId: string, amountCents: number, breakdown: object) {
    const row = (await this.db.query(
      `INSERT INTO driver_transfers (payment_id, trip_id, driver_id, amount_cents, breakdown) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (payment_id) DO UPDATE SET payment_id = EXCLUDED.payment_id RETURNING id`,
      [paymentId, tripId, driverId, amountCents, breakdown])).rows[0];
    await this.sendTransfer(row.id);
  }

  private async sendTransfer(transferRowId: string) {
    const t = (await this.db.query(
      `SELECT t.*, a.stripe_account_id, a.transfers_active, p.stripe_charge_id, p.stripe_account
         FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
         -- The driver's payout account on the platform account the rider paid.
         LEFT JOIN driver_payout_accounts a ON a.driver_id = t.driver_id AND a.stripe_account = p.stripe_account
        WHERE t.id = $1`, [transferRowId])).rows[0];
    if (!t || t.status === 'sent' || !t.transfers_active) return;
    const amount = t.amount_cents - t.reversed_cents - await this.cashOffset(t);
    if (amount <= 0) {
      await this.db.query(`UPDATE driver_transfers SET status = 'sent', sent_at = now() WHERE id = $1`, [t.id]);
      return;
    }
    try {
      const r = await this.gatewayFor(t.stripe_account).transfer({
        account_id: t.stripe_account_id, amount_cents: amount, source_charge_id: t.stripe_charge_id,
        transfer_group: `trip_${t.trip_id}`, metadata: { trip_id: t.trip_id, driver_id: t.driver_id },
        idempotency_key: `transfer:${t.id}:${amount}`,
      });
      await this.db.query(`UPDATE driver_transfers SET status = 'sent', stripe_transfer_id = $2, sent_at = now() WHERE id = $1`, [t.id, r.id]);
    } catch (e) {
      this.log('payments: transfer failed', { transfer_id: t.id, error: (e as Error).message });
      await this.db.query(`UPDATE driver_transfers SET status = 'failed' WHERE id = $1`, [t.id]);
    }
  }

  /**
   * How much of a payout is kept for cash the driver already collected. Decided once per payout, under a
   * lock on the driver so two payouts never settle the same cash. Tips are never touched, and only the
   * account that taxi rides go through is used (cash is for taxis).
   */
  private async cashOffset(t: { id: string; driver_id: string; stripe_account: StripeAccountKey }): Promise<number> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT 1 FROM drivers WHERE id = $1 FOR UPDATE`, [t.driver_id]);
      const x = (await client.query(
        `SELECT x.cash_offset_cents, p.kind, x.amount_cents - x.reversed_cents - COALESCE((x.breakdown->>'tip_cents')::int, 0) AS room
           FROM driver_transfers x JOIN payments p ON p.id = x.payment_id WHERE x.id = $1`, [t.id])).rows[0];
      let offset = x.cash_offset_cents as number | null;
      if (offset == null) {
        offset = x.kind === 'tip' || t.stripe_account !== this.accountFor('taxi') ? 0 : Math.max(0, Math.min(x.room, await this.cashDue(t.driver_id, client)));
        await client.query(`UPDATE driver_transfers SET cash_offset_cents = $2 WHERE id = $1`, [t.id, offset]);
      }
      await client.query('COMMIT');
      return offset;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
  }

  /** Staff: retry transfers that failed (for example while the platform balance was short). */
  async retryFailedTransfers() {
    const rows = (await this.db.query(`UPDATE driver_transfers SET status = 'held' WHERE status = 'failed' RETURNING id`)).rows;
    for (const r of rows) await this.sendTransfer(r.id);
    return rows.length;
  }

  // ------------------------------------------------------------------ receipts
  async issueReceipt(tripId: string) {
    const existing = (await this.db.query(`SELECT id FROM receipts WHERE trip_id = $1`, [tripId])).rows[0];
    if (existing) return;
    const t = (await this.db.query(
      `SELECT t.id, t.service_type, t.operator_type, t.pickup_address, t.dropoff_address, t.requested_at, t.completed_at, t.distance_m,
              t.quote, t.final_quote, t.charged_cents, t.meter, t.market_setting_id, t.payment_method, j.code AS jurisdiction_code,
              t.promo_discount_cents, (SELECT code FROM promo_codes WHERE id = t.promo_code_id) AS promo_code,
              du.full_name AS driver_name, d.gst_hst_number AS driver_gst_hst_number, d.qst_number AS driver_qst_number
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
         LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users du ON du.id = d.user_id
        WHERE t.id = $1`, [tripId])).rows[0];
    const market = t.market_setting_id && this.cfg.marketFor ? await this.cfg.marketFor(t.market_setting_id) : null;
    const remitter = await this.freezeRemitter(tripId, market);
    const payload = buildReceipt(t, { remitter, platform: this.cfg.platform, market });
    await this.db.query(`INSERT INTO receipts (trip_id, payload) VALUES ($1, $2) ON CONFLICT (trip_id) DO NOTHING`, [tripId, payload]);
    await this.hook('afterReceipt', () => this.cfg.afterReceipt?.(tripId));
  }

  /** The environment default for a place: Quebec trips follow quebecTaxRemitter. */
  remitterForCode(jurisdictionCode: string): TaxRemitter {
    return isQuebec(jurisdictionCode) ? (this.cfg.quebecTaxRemitter ?? 'driver') : this.cfg.taxRemitter;
  }

  /**
   * Who remits the GST/QST on a trip's fare, decided once and stored on the trip (at receipt time):
   * the driver's own exception set by staff, else the market's setting in the portal, else the
   * environment default. The receipt, the driver's transfer and the statements all read the stored value.
   */
  private async freezeRemitter(tripId: string, market?: MarketSettings | null): Promise<TaxRemitter> {
    const t = (await this.db.query(
      `SELECT t.tax_remitter, t.market_setting_id, j.code, d.tax_remitter AS driver_tax_remitter
         FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id LEFT JOIN drivers d ON d.id = t.driver_id
        WHERE t.id = $1`, [tripId])).rows[0];
    if (!t) return this.cfg.taxRemitter;
    if (isTaxRemitter(t.tax_remitter)) return t.tax_remitter;
    if (market === undefined) market = t.market_setting_id && this.cfg.marketFor ? await this.cfg.marketFor(t.market_setting_id) : null;
    const r = resolveTaxRemitter(t.driver_tax_remitter, market, this.remitterForCode(t.code));
    const row = (await this.db.query(
      `UPDATE trips SET tax_remitter = COALESCE(tax_remitter, $2) WHERE id = $1 RETURNING tax_remitter`, [tripId, r])).rows[0];
    return row?.tax_remitter ?? r;
  }

  private remitterFor(tripId: string): Promise<TaxRemitter> {
    return this.freezeRemitter(tripId);
  }

  /** The GST/QST mode that applies to a driver's next trips, shown in the driver app. */
  async driverTaxRemitter(driverId: string): Promise<{ tax_remitter: TaxRemitter; source: 'driver' | 'market' | 'default' }> {
    const d = (await this.db.query(
      `SELECT d.tax_remitter, j.code FROM drivers d LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id WHERE d.id = $1`, [driverId])).rows[0];
    if (isTaxRemitter(d?.tax_remitter)) return { tax_remitter: d.tax_remitter, source: 'driver' };
    const market = this.cfg.marketForDriver ? await this.cfg.marketForDriver(driverId).catch(() => null) : null;
    if (isTaxRemitter(market?.tax.remitter)) return { tax_remitter: market!.tax.remitter, source: 'market' };
    return { tax_remitter: this.remitterForCode(d?.code ?? market?.market ?? ''), source: 'default' };
  }

  /** A hook failure (e.g. Revenu Québec unreachable) never undoes a payment; it is logged and retried elsewhere. */
  private async hook(name: string, fn: () => Promise<unknown> | undefined) {
    try { await fn(); } catch (e) { this.log(`payments: ${name} failed`, { error: (e as Error).message }); }
  }

  async receipt(tripId: string) {
    const r = (await this.db.query(`SELECT receipt_number, issued_at, payload FROM receipts WHERE trip_id = $1`, [tripId])).rows[0];
    if (!r) return null;
    const tip = await this.payment(tripId, 'tip');
    const refunds = (await this.db.query(
      `SELECT r.amount_cents, r.reason, r.status, r.created_at, p.kind FROM refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.trip_id = $1 AND r.status <> 'failed' ORDER BY r.created_at`, [tripId])).rows;
    const tipCents = tip?.status === 'captured' ? tip.captured_cents : 0;
    // Paid in the app (card, Apple Pay, Google Pay): the fare was captured on the card. Only then a tip.
    const fare = await this.payment(tripId, 'fare');
    const paidInApp = fare?.status === 'captured';
    const refunded = refunds.reduce((s, x) => s + x.amount_cents, 0);
    const extras = this.cfg.receiptExtras ? await this.cfg.receiptExtras(tripId).catch(() => null) : null;
    return {
      ...extras,
      receipt_number: Number(r.receipt_number), issued_at: r.issued_at, ...r.payload,
      tip_after_trip_cents: tipCents,
      refunds: refunds.map((x) => ({ amount_cents: x.amount_cents, reason: x.reason, status: x.status, created_at: x.created_at, kind: x.kind })),
      net_paid_cents: r.payload.total_cents + tipCents - refunded,
      paid_in_app: paidInApp,
      payment_method: r.payload.payment_method ?? (paidInApp ? 'card' : null),
      tip_allowed: paidInApp && !tip,
    };
  }

  // ------------------------------------------------------------------ webhooks
  async handleEvent(ev: GatewayEvent): Promise<{ duplicate: boolean; start_dispatch?: string }> {
    const fresh = await this.db.query(`INSERT INTO payment_events (stripe_event_id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ev.id, ev.type]);
    if (!fresh.rowCount) return { duplicate: true };
    try {
      switch (ev.type) {
        case 'intent.updated': {
          let pay = (await this.db.query(`SELECT id, trip_id, kind, status, stripe_checkout_session_id FROM payments WHERE stripe_payment_intent_id = $1`, [ev.intent.id])).rows[0];
          // A street hail paid on the Stripe page: the payment is found by the id TransPo put on it.
          if (!pay && ev.intent.metadata?.payment_id && ev.intent.metadata.street_hail === '1') {
            pay = (await this.db.query(`SELECT id, trip_id, kind, status, stripe_checkout_session_id FROM payments WHERE id = $1 AND stripe_payment_intent_id IS NULL`,
              [ev.intent.metadata.payment_id])).rows[0];
          }
          if (!pay) return { duplicate: false };
          await this.applyIntent(pay.id, ev.intent);
          if (pay.stripe_checkout_session_id && ev.intent.status === 'captured') await this.finishStreetHail(pay.trip_id);
          // 3-D Secure finished outside the app's confirm call: the trip can now be dispatched.
          if (pay.kind === 'fare' && pay.status === 'requires_action' && ev.intent.status === 'authorized') return { duplicate: false, start_dispatch: pay.trip_id };
          return { duplicate: false };
        }
        case 'account.updated':
          await this.syncAccount(ev.account);
          return { duplicate: false };
        case 'refund.updated': {
          const r = (await this.db.query(`SELECT id, payment_id, amount_cents, status FROM refunds WHERE stripe_refund_id = $1`, [ev.refund_id])).rows[0];
          if (r && r.status !== ev.status && ev.status === 'failed') {
            await this.db.query(`UPDATE refunds SET status = 'failed' WHERE id = $1`, [r.id]);
            await this.db.query(`UPDATE payments SET refunded_cents = GREATEST(0, refunded_cents - $2) WHERE id = $1`, [r.payment_id, r.amount_cents]);
          } else if (r) {
            await this.db.query(`UPDATE refunds SET status = $2 WHERE id = $1`, [r.id, ev.status]);
          }
          return { duplicate: false };
        }
        case 'dispute.created':
          await this.db.query(`UPDATE payments SET disputed = true, updated_at = now() WHERE stripe_payment_intent_id = $1 OR stripe_charge_id = $2`,
            [ev.payment_intent_id, ev.charge_id]);
          return { duplicate: false };
        default:
          return { duplicate: false };
      }
    } catch (e) {
      // Let Stripe retry: forget the event so the retry is processed.
      await this.db.query(`DELETE FROM payment_events WHERE stripe_event_id = $1`, [ev.id]);
      throw e;
    }
  }

  // ------------------------------------------------------------------ helpers
  async payment(tripId: string, kind: 'fare' | 'fare_extra' | 'tip') {
    return (await this.db.query(`SELECT * FROM payments WHERE trip_id = $1 AND kind = $2`, [tripId, kind])).rows[0] ?? null;
  }

  async paymentSummary(tripId: string) {
    const rows = (await this.db.query(
      `SELECT kind, status, authorized_cents, captured_cents, refunded_cents, failure_code, disputed, stripe_account FROM payments WHERE trip_id = $1 ORDER BY kind`, [tripId])).rows;
    const transfers = (await this.db.query(
      `SELECT t.status, t.amount_cents, t.reversed_cents, t.cash_offset_cents, t.breakdown, p.kind FROM driver_transfers t JOIN payments p ON p.id = t.payment_id WHERE t.trip_id = $1`, [tripId])).rows;
    const refunds = (await this.db.query(`SELECT id, amount_cents, reversal_cents, reason, status, created_at FROM refunds WHERE trip_id = $1 ORDER BY created_at`, [tripId])).rows;
    return { payments: rows, transfers, refunds };
  }

  private async trip(id: string): Promise<TripRow> {
    const t = (await this.db.query(
      `SELECT id, service_type, status, customer_id, driver_id, quote, final_quote, charged_cents, promo_code_id, promo_discount_cents FROM trips WHERE id = $1`, [id])).rows[0];
    if (!t) throw new PaymentError('trip_not_found', 404);
    return t;
  }

  private async applyIntent(paymentId: string, i: IntentResult) {
    await this.db.query(
      `UPDATE payments SET stripe_payment_intent_id = $2, status = $3, authorized_cents = GREATEST(authorized_cents, $4),
              captured_cents = GREATEST(captured_cents, $5), stripe_charge_id = COALESCE($6, stripe_charge_id), failure_code = $7, updated_at = now()
        WHERE id = $1`,
      [paymentId, i.id, i.status, i.amount_cents, i.captured_cents, i.charge_id, i.failure_code]);
  }

  private paymentView(i: IntentResult, account: StripeAccountKey = 'taxi') {
    return {
      status: i.status,
      amount_cents: i.amount_cents,
      stripe_account: account,
      // 3-D Secure runs with the publishable key of the account that holds the payment.
      ...(i.status === 'requires_action' ? { client_secret: i.client_secret, publishable_key: this.gatewayFor(account).publishableKey } : {}),
      ...(i.failure_code ? { failure_code: i.failure_code } : {}),
    };
  }
}

/** Card hold at booking: parcels the upfront total; metered taxis the estimate plus room for traffic. */
export function holdCents(trip: Pick<TripRow, 'service_type' | 'quote'>): number {
  return trip.service_type === 'taxi' ? meterHoldCents(trip.quote) : trip.quote.total_cents;
}

export { GatewayError };
