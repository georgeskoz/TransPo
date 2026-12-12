import type pg from 'pg';
import { driverShare, fareTaxes, feeTaxOn, finalCharge, isQuebec, isTaxRemitter, meterHoldCents, resolveTaxRemitter, reversalFor, type MarketSettings, type Quote, type TaxRemitter, type TaxRules } from '@transpo/pricing';
import { GatewayError, type GatewayEvent, type IntentResult, type PaymentGateway, type PayoutAccountStatus } from './gateway';
import { buildReceipt } from './receipts';

export interface TripRow {
  id: string;
  service_type: 'taxi' | 'parcel';
  status: string;
  customer_id: string;
  driver_id: string | null;
  quote: Quote;
  final_quote: Quote | null;
  charged_cents: number | null;
}

/** Final pricing inputs for a trip, recomputed from its stored tariff and tax rules. */
export interface TripPricing {
  rules: TaxRules;
  /** The meter for the distance actually driven, priced like the quote (null without a reading). */
  metered: Quote | null;
}

export interface MeterReading { distance_m: number; wait_seconds: number }

export interface PaymentsConfig {
  gateway: PaymentGateway;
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
  readonly gateway: PaymentGateway;
  constructor(private db: pg.Pool, private cfg: PaymentsConfig, private pricing: (trip: TripRow, meter: MeterReading | null) => Promise<TripPricing>) {
    this.gateway = cfg.gateway;
  }

  private log(msg: string, extra?: Record<string, unknown>) { this.cfg.log?.(msg, extra); }

  // ------------------------------------------------------------------ rider cards
  async customerFor(userId: string): Promise<{ customer_id: string; default_payment_method_id: string | null }> {
    const hit = (await this.db.query(`SELECT stripe_customer_id, default_payment_method_id FROM payment_customers WHERE user_id = $1`, [userId])).rows[0];
    if (hit) return { customer_id: hit.stripe_customer_id, default_payment_method_id: hit.default_payment_method_id };
    const u = (await this.db.query(`SELECT email, phone_e164, full_name FROM users WHERE id = $1`, [userId])).rows[0];
    const id = await this.gateway.createCustomer({ user_id: userId, email: u?.email, phone: u?.phone_e164, name: u?.full_name });
    await this.db.query(`INSERT INTO payment_customers (user_id, stripe_customer_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`, [userId, id]);
    return this.customerFor(userId);
  }

  async startCardSetup(userId: string) {
    const c = await this.customerFor(userId);
    const s = await this.gateway.startCardSetup(c.customer_id);
    return { provider: this.gateway.name, publishable_key: this.gateway.publishableKey, customer_id: c.customer_id, ...s };
  }

  async listCards(userId: string) {
    const c = await this.customerFor(userId);
    const cards = await this.gateway.listCards(c.customer_id);
    // The default is the one picked last, else the most recently added card.
    const def = cards.find((x) => x.id === c.default_payment_method_id)?.id ?? cards.at(-1)?.id ?? null;
    return cards.map((x) => ({ ...x, is_default: x.id === def }));
  }

  async setDefaultCard(userId: string, paymentMethodId: string) {
    const cards = await this.listCards(userId);
    if (!cards.some((c) => c.id === paymentMethodId)) throw new PaymentError('card_not_found', 404);
    await this.db.query(`UPDATE payment_customers SET default_payment_method_id = $2 WHERE user_id = $1`, [userId, paymentMethodId]);
  }

  async removeCard(userId: string, paymentMethodId: string) {
    const c = await this.customerFor(userId);
    await this.gateway.removeCard(c.customer_id, paymentMethodId);
    await this.db.query(`UPDATE payment_customers SET default_payment_method_id = NULL WHERE user_id = $1 AND default_payment_method_id = $2`, [userId, paymentMethodId]);
  }

  /** The card a booking will be charged to; throws 402 no_payment_method when there is none. */
  async defaultCard(userId: string): Promise<{ customer_id: string; payment_method_id: string }> {
    const c = await this.customerFor(userId);
    const def = (await this.listCards(userId)).find((x) => x.is_default);
    if (!def) throw new PaymentError('no_payment_method', 402);
    return { customer_id: c.customer_id, payment_method_id: def.id };
  }

  // ------------------------------------------------------------------ booking hold
  /**
   * Holds the trip's upfront total on the rider's card. The rider is in the app, so 3-D Secure
   * can be asked for: the result then carries a client_secret and dispatch waits for confirmTrip.
   */
  async authorizeTrip(tripId: string, card: { customer_id: string; payment_method_id: string }) {
    const trip = await this.trip(tripId);
    const amount = holdCents(trip);
    const pay = (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents) VALUES ($1, 'fare', $2)
       ON CONFLICT (trip_id, kind) DO UPDATE SET updated_at = now() RETURNING id`, [tripId, amount])).rows[0];
    const intent = await this.gateway.authorize({
      customer_id: card.customer_id,
      payment_method_id: card.payment_method_id,
      amount_cents: amount,
      description: `TransPo ${trip.service_type === 'taxi' ? 'ride' : 'delivery'} ${tripId.slice(0, 8)}`,
      metadata: { trip_id: tripId, payment_id: pay.id, kind: 'fare' },
      idempotency_key: `authorize:${pay.id}`,
      off_session: false,
    });
    await this.applyIntent(pay.id, intent);
    return this.paymentView(intent);
  }

  /** After 3-D Secure in the app: re-reads the hold. Returns true when dispatch may start. */
  async confirmTrip(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_payment_intent_id) throw new PaymentError('payment_not_found', 404);
    const intent = await this.gateway.getIntent(pay.stripe_payment_intent_id);
    await this.applyIntent(pay.id, intent);
    return this.paymentView(intent);
  }

  /** Releases the hold when a trip is cancelled or nobody took it. Safe to call more than once. */
  async releaseTrip(tripId: string) {
    const pay = await this.payment(tripId, 'fare');
    if (!pay?.stripe_payment_intent_id || !['authorized', 'requires_action', 'pending'].includes(pay.status)) return;
    try {
      const intent = await this.gateway.cancel(pay.stripe_payment_intent_id, `cancel:${pay.id}`);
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
      // charged_cents = what the rider owes; the hold covers it, or the rest is a second charge.
      // platform_fee_cents = TransPo's fee on the price actually charged (the meter for taxis).
      await this.db.query(`UPDATE trips SET final_quote = $2, charged_cents = $3, platform_fee_cents = $4 WHERE id = $1`,
        [tripId, { ...f.quote, fare_basis: f.basis }, f.amount_cents, f.quote.driver_payout.platform_fee_cents]);
      const amount = Math.min(f.amount_cents, pay.authorized_cents);
      try {
        const intent = await this.gateway.capture(pay.stripe_payment_intent_id, amount, `capture:${pay.id}`);
        await this.applyIntent(pay.id, intent);
      } catch (e) {
        this.log('payments: capture failed', { trip_id: tripId, error: (e as Error).message });
        // The hold may have expired (7 days) or been cancelled: re-sync, the admin queue shows it.
        await this.applyIntent(pay.id, await this.gateway.getIntent(pay.stripe_payment_intent_id));
        return { status: 'capture_failed' as const };
      }
      trip = await this.trip(tripId);
    }
    const fresh = await this.payment(tripId, 'fare');
    if (fresh.status !== 'captured') return { status: fresh.status as string };

    // Meter above the hold: charge the difference to the same card, off-session.
    const owedExtra = Math.max(0, (trip.charged_cents ?? 0) - fresh.captured_cents);
    const extra = owedExtra > 0 ? await this.chargeExtra(trip, owedExtra) : null;

    await this.issueReceipt(tripId);
    if (trip.driver_id) {
      rules ??= (await this.pricing(trip, null)).rules;
      const final = trip.final_quote ?? trip.quote;
      const remitter = await this.remitterFor(tripId);
      const msId = (await this.db.query(`SELECT market_setting_id FROM trips WHERE id = $1`, [tripId])).rows[0]?.market_setting_id;
      const market = msId && this.cfg.marketFor ? await this.cfg.marketFor(msId) : null;
      // GST/QST on TransPo's fee, taken from the driver's share (on unless the market turns it off).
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

  /** The part of a metered fare above the card hold, charged once to the rider's default card. */
  private async chargeExtra(trip: TripRow, amountCents: number) {
    const existing = await this.payment(trip.id, 'fare_extra');
    if (existing && ['captured', 'pending'].includes(existing.status)) return existing;
    if (existing?.status === 'failed') return existing; // staff retry it from the portal; never charge twice on our own
    const pay = existing ?? (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents) VALUES ($1, 'fare_extra', $2) ON CONFLICT (trip_id, kind) DO UPDATE SET updated_at = now() RETURNING *`,
      [trip.id, amountCents])).rows[0];
    try {
      const card = await this.defaultCard(trip.customer_id);
      const intent = await this.gateway.authorize({
        ...card, amount_cents: amountCents, capture: true, off_session: true,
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
    const card = await this.defaultCard(userId);
    const pay = (await this.db.query(
      `INSERT INTO payments (trip_id, kind, authorized_cents) VALUES ($1, 'tip', $2) ON CONFLICT (trip_id, kind) DO NOTHING RETURNING id`,
      [tripId, amountCents])).rows[0];
    if (!pay) throw new PaymentError('already_tipped', 409);
    const intent = await this.gateway.authorize({
      ...card, amount_cents: amountCents, capture: true, off_session: false,
      description: `TransPo tip ${tripId.slice(0, 8)}`, metadata: { trip_id: tripId, payment_id: pay.id, kind: 'tip' },
      idempotency_key: `tip:${pay.id}`,
    });
    await this.applyIntent(pay.id, intent);
    if (intent.status === 'captured') {
      // Voluntary tips are not taxable and go to the driver in full.
      await this.queueTransfer(pay.id, tripId, trip.driver_id, amountCents, { net_cents: 0, tax_cents: 0, tip_cents: amountCents, amount_cents: amountCents });
    }
    return this.paymentView(intent);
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
      const r = await this.gateway.refund({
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
      if (tr.status === 'sent') {
        await this.gateway.reverseTransfer({ transfer_id: tr.stripe_transfer_id, amount_cents: reversal, idempotency_key: `reversal:${row.id}` });
      }
      // A held transfer is simply reduced before it is ever sent.
      await this.db.query(`UPDATE driver_transfers SET reversed_cents = reversed_cents + $2 WHERE id = $1`, [tr.id, reversal]);
    }
    return { id: row.id, amount_cents: amount, reversal_cents: reversal, status };
  }

  // ------------------------------------------------------------------ driver payouts
  async payoutStatus(driverId: string) {
    const row = (await this.db.query(`SELECT * FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0];
    const sums = (await this.db.query(
      `SELECT status, COALESCE(SUM(amount_cents - reversed_cents), 0)::int AS cents, COUNT(*)::int AS n
         FROM driver_transfers WHERE driver_id = $1 GROUP BY status`, [driverId])).rows;
    const by = (s: string) => sums.find((r) => r.status === s) ?? { cents: 0, n: 0 };
    return {
      account: row ? {
        details_submitted: row.details_submitted, payouts_enabled: row.payouts_enabled, transfers_active: row.transfers_active,
        requirements_due: row.requirements_due,
      } : null,
      ready: !!row?.transfers_active && !!row?.payouts_enabled,
      held_cents: by('held').cents,
      sent_cents: by('sent').cents,
      /** Who remits the GST/QST on this driver's fares: 'driver' = paid out to them, they remit it. */
      ...(await this.driverTaxRemitter(driverId)),
    };
  }

  /** Creates the driver's Stripe account if needed and returns a one-time onboarding link. */
  async startOnboarding(driverId: string) {
    let row = (await this.db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0];
    if (!row) {
      const u = (await this.db.query(`SELECT u.email, u.phone_e164 FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.id = $1`, [driverId])).rows[0];
      const acct = await this.gateway.createPayoutAccount({ driver_id: driverId, email: u?.email, phone: u?.phone_e164 });
      await this.db.query(`INSERT INTO driver_payout_accounts (driver_id, stripe_account_id) VALUES ($1, $2) ON CONFLICT (driver_id) DO NOTHING`, [driverId, acct.id]);
      await this.syncAccount(acct);
      row = (await this.db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0];
    }
    const url = await this.gateway.onboardingLink(row.stripe_account_id, { return_url: this.cfg.driverReturnUrl, refresh_url: this.cfg.driverRefreshUrl });
    return { url };
  }

  /** The driver came back from onboarding: refresh their status without waiting for the webhook. */
  async refreshPayoutAccount(driverId: string) {
    const row = (await this.db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0];
    if (row) await this.syncAccount(await this.gateway.getPayoutAccount(row.stripe_account_id));
    return this.payoutStatus(driverId);
  }

  async dashboardLink(driverId: string) {
    const row = (await this.db.query(`SELECT stripe_account_id, details_submitted FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0];
    if (!row?.details_submitted) throw new PaymentError('payout_setup_not_finished', 409);
    return { url: await this.gateway.dashboardLink(row.stripe_account_id) };
  }

  async syncAccount(a: PayoutAccountStatus) {
    const upd = await this.db.query(
      `UPDATE driver_payout_accounts SET details_submitted = $2, payouts_enabled = $3, transfers_active = $4, requirements_due = $5, updated_at = now()
        WHERE stripe_account_id = $1 RETURNING driver_id`,
      [a.id, a.details_submitted, a.payouts_enabled, a.transfers_active, a.requirements_due]);
    const driverId = upd.rows[0]?.driver_id;
    if (driverId && a.transfers_active) await this.releaseHeld(driverId);
  }

  /** Sends every held transfer for a driver whose account can now receive money. */
  async releaseHeld(driverId: string) {
    const held = (await this.db.query(`SELECT id FROM driver_transfers WHERE driver_id = $1 AND status = 'held' ORDER BY created_at`, [driverId])).rows;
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
      `SELECT t.*, a.stripe_account_id, a.transfers_active, p.stripe_charge_id
         FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
         LEFT JOIN driver_payout_accounts a ON a.driver_id = t.driver_id
        WHERE t.id = $1`, [transferRowId])).rows[0];
    if (!t || t.status === 'sent' || !t.transfers_active) return;
    const amount = t.amount_cents - t.reversed_cents;
    if (amount <= 0) {
      await this.db.query(`UPDATE driver_transfers SET status = 'sent', sent_at = now() WHERE id = $1`, [t.id]);
      return;
    }
    try {
      const r = await this.gateway.transfer({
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
              t.quote, t.final_quote, t.charged_cents, t.meter, t.market_setting_id, j.code AS jurisdiction_code,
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
    const refunded = refunds.reduce((s, x) => s + x.amount_cents, 0);
    const extras = this.cfg.receiptExtras ? await this.cfg.receiptExtras(tripId).catch(() => null) : null;
    return {
      ...extras,
      receipt_number: Number(r.receipt_number), issued_at: r.issued_at, ...r.payload,
      tip_after_trip_cents: tipCents,
      refunds: refunds.map((x) => ({ amount_cents: x.amount_cents, reason: x.reason, status: x.status, created_at: x.created_at, kind: x.kind })),
      net_paid_cents: r.payload.total_cents + tipCents - refunded,
    };
  }

  // ------------------------------------------------------------------ webhooks
  async handleEvent(ev: GatewayEvent): Promise<{ duplicate: boolean; start_dispatch?: string }> {
    const fresh = await this.db.query(`INSERT INTO payment_events (stripe_event_id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ev.id, ev.type]);
    if (!fresh.rowCount) return { duplicate: true };
    try {
      switch (ev.type) {
        case 'intent.updated': {
          const pay = (await this.db.query(`SELECT id, trip_id, kind, status FROM payments WHERE stripe_payment_intent_id = $1`, [ev.intent.id])).rows[0];
          if (!pay) return { duplicate: false };
          await this.applyIntent(pay.id, ev.intent);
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
      `SELECT kind, status, authorized_cents, captured_cents, refunded_cents, failure_code, disputed FROM payments WHERE trip_id = $1 ORDER BY kind`, [tripId])).rows;
    const transfers = (await this.db.query(
      `SELECT t.status, t.amount_cents, t.reversed_cents, t.breakdown, p.kind FROM driver_transfers t JOIN payments p ON p.id = t.payment_id WHERE t.trip_id = $1`, [tripId])).rows;
    const refunds = (await this.db.query(`SELECT id, amount_cents, reversal_cents, reason, status, created_at FROM refunds WHERE trip_id = $1 ORDER BY created_at`, [tripId])).rows;
    return { payments: rows, transfers, refunds };
  }

  private async trip(id: string): Promise<TripRow> {
    const t = (await this.db.query(
      `SELECT id, service_type, status, customer_id, driver_id, quote, final_quote, charged_cents FROM trips WHERE id = $1`, [id])).rows[0];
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

  private paymentView(i: IntentResult) {
    return {
      status: i.status,
      amount_cents: i.amount_cents,
      ...(i.status === 'requires_action' ? { client_secret: i.client_secret } : {}),
      ...(i.failure_code ? { failure_code: i.failure_code } : {}),
    };
  }
}

/** Card hold at booking: parcels the upfront total; metered taxis the estimate plus room for traffic. */
export function holdCents(trip: Pick<TripRow, 'service_type' | 'quote'>): number {
  return trip.service_type === 'taxi' ? meterHoldCents(trip.quote) : trip.quote.total_cents;
}

export { GatewayError };
