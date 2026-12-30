// Payments end to end against PostgreSQL + PostGIS (migrated + seeded), with the in-memory
// FakeGateway standing in for Stripe. Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { FakeGateway } from '../src/payments/fake-gateway';
import { paymentsConfigFromEnv } from '../src/payments/config';
import { meterHoldCents } from '@transpo/pricing';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };

const RIDER = '10000000-0000-0000-0000-0000000000e1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000000e2';
const STAFF = '10000000-0000-0000-0000-0000000000e3';
const DRIVER = '20000000-0000-0000-0000-0000000000e1';
const PHONES = { rider: '+18195550601', driver: '+16135550602' };
const STAFF_EMAIL = 'payments-staff@transpo.test';

type Msg = Record<string, any>;
class Client {
  msgs: Msg[] = [];
  private waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  constructor(public ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }
  next(pred: (m: Msg) => boolean, ms = 4000): Promise<Msg> {
    const hit = this.msgs.find(pred);
    if (hit) { this.msgs.splice(this.msgs.indexOf(hit), 1); return Promise.resolve(hit); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(this.msgs.map((x) => x.type))}`)), ms);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); this.msgs.splice(this.msgs.indexOf(m), 1); resolve(m); } });
    });
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
}

describe.skipIf(!url)('payments (PostGIS + fake Stripe)', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 } },
    platformFeeRate: 0.2,
    payments: {
      gateway, taxRemitter: 'driver', driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    },
  });
  let base = '';
  const open: WebSocket[] = [];
  const h: Record<'rider' | 'driver' | 'staff', Record<string, string>> = { rider: {}, driver: {}, staff: {} };

  async function signIn(dest: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, dest.email!);
      return { authorization: `Bearer ${res.json().access_token}` };
    }
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...dest, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });
  const webhook = (event: object, signature = 'fake') =>
    app.inject({ method: 'POST', url: '/v1/payments/webhook', payload: JSON.stringify(event), headers: { 'content-type': 'application/json', 'stripe-signature': signature } });

  async function driverOnline() {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${h.driver.authorization!.slice(7)}`]);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    c.send({ type: 'location', ...RIDEAU_CENTRE });
    await new Promise((r) => setTimeout(r, 50));
    return c;
  }

  /** Books a ride, has the driver accept it and drive it to the given status. */
  async function ride(until: 'matched' | 'in_progress' = 'in_progress', extra: object = {}) {
    const driver = await driverOnline();
    const res = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, tip_rate: 0.1, ...extra }, h.rider);
    expect(res.statusCode).toBe(201);
    const trip = res.json();
    const offer = await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: offer.trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    if (until === 'in_progress') {
      for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${trip.id}/status`, { status }, h.driver)).statusCode).toBe(200);
    }
    return trip;
  }
  const paymentRow = async (tripId: string, kind = 'fare') => (await db.query(`SELECT * FROM payments WHERE trip_id = $1 AND kind = $2`, [tripId, kind])).rows[0];
  const transferRow = async (tripId: string, kind = 'fare') => (await db.query(
    `SELECT t.* FROM driver_transfers t JOIN payments p ON p.id = t.payment_id WHERE t.trip_id = $1 AND p.kind = $2`, [tripId, kind])).rows[0];

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id = '${RIDER}'`;
    await db.query(`DELETE FROM refunds WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM driver_transfers WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM payments WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM receipts WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM promo_codes WHERE code LIKE 'PAYTEST%' OR description = 'paytest-random'`);
    await db.query(`DELETE FROM promo_batches WHERE name LIKE 'paytest%'`);
    await db.query(`DELETE FROM driver_payout_accounts WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    await db.query(`DELETE FROM payment_events WHERE stripe_event_id LIKE 'evt_test_%'`);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONES.rider, PHONES.driver, STAFF_EMAIL]]);
    // Free these contact details if an older run left them on other test users.
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = ANY($1) AND NOT id = ANY($2)`, [[PHONES.rider, PHONES.driver], [RIDER, DRIVER_USER]]);
    await db.query(`UPDATE users SET email = NULL WHERE lower(email) = $1 AND id <> $2`, [STAFF_EMAIL, STAFF]);
    await db.query(`INSERT INTO users (id, phone_e164, email) VALUES ($1, $4, NULL), ($2, $5, NULL), ($3, NULL, $6)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`,
      [RIDER, DRIVER_USER, STAFF, PHONES.rider, PHONES.driver, STAFF_EMAIL]);
    await db.query(`UPDATE users SET full_name = 'Dana Driver' WHERE id = $1`, [DRIVER_USER]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [STAFF]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'taxi')`, [DRIVER, DRIVER_USER]);
    const schema = bundledSchema(['CA-ON-OTTAWA'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0];
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j.id, key]);
    }
    h.rider = await signIn({ phone: PHONES.rider }, 'rider');
    h.driver = await signIn({ phone: PHONES.driver }, 'driver');
    h.staff = await signIn({ email: STAFF_EMAIL }, 'admin');
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    await db.query(`UPDATE drivers SET active_mode = 'taxi' WHERE id = $1`, [DRIVER]);
    await app.live.hub.store.remove(DRIVER);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await cleanup();
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [[RIDER, DRIVER_USER, STAFF]]);
    await app.close();
    await db.end();
  });

  // ---------------------------------------------------------------- cards
  it('needs a saved card to book, and lets the rider add, list and pick cards', async () => {
    expect((await get('/v1/payments/config', {})).json()).toEqual({
      enabled: true, provider: 'fake', publishable_key: null,
      // One account for everything (no STRIPE_PARCEL_* keys).
      accounts: [{ key: 'taxi', services: ['taxi', 'parcel'], provider: 'fake', publishable_key: null, label: null, apple_pay: false }],
    });
    const none = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider);
    expect(none.statusCode).toBe(402);
    expect(none.json().error).toBe('no_payment_method');

    const setup = await post('/v1/payments/setup', {}, h.rider);
    expect(setup.statusCode).toBe(200);
    expect(setup.json()).toMatchObject({ provider: 'fake', customer_id: expect.stringMatching(/^cus_fake_/), setup_intent_client_secret: expect.any(String) });
    expect((await post('/v1/payments/setup', {}, h.driver)).statusCode).toBe(403); // riders only

    await post('/v1/payments/methods/test-card', { payment_method: 'pm_card_mastercard' }, h.rider);
    const cards = (await post('/v1/payments/methods/test-card', {}, h.rider)).json();
    expect(cards).toHaveLength(2);
    expect(cards.filter((c: any) => c.is_default)).toEqual([expect.objectContaining({ last4: '4242', brand: 'visa' })]);

    const mc = cards.find((c: any) => c.brand === 'mastercard');
    const picked = (await post(`/v1/payments/methods/${mc.id}/default`, {}, h.rider)).json();
    expect(picked.find((c: any) => c.is_default).id).toBe(mc.id);
    const del = await app.inject({ method: 'DELETE', url: `/v1/payments/methods/${mc.id}`, headers: h.rider });
    expect(del.json()).toEqual([expect.objectContaining({ brand: 'visa', is_default: true })]);
  });

  // ---------------------------------------------------------------- booking, meter cap, receipt
  /** The meter ran for `minutes` before drop-off (tests complete trips within milliseconds). */
  const meterRanFor = (tripId: string, minutes: number) =>
    db.query(`UPDATE trips SET started_at = now() - make_interval(mins => $2) WHERE id = $1`, [tripId, minutes]);

  it('holds the estimate plus room for traffic, and charges the meter when it comes in lower', async () => {
    await app.inject({ method: 'PUT', url: '/v1/drivers/me/tax-numbers', payload: { gst_hst_number: '123456789 RT 0001' }, headers: h.driver });
    const trip = await ride();
    const hold = meterHoldCents((await db.query(`SELECT quote FROM trips WHERE id = $1`, [trip.id])).rows[0].quote);
    expect(hold).toBeGreaterThanOrEqual(trip.total_cents + 1000);
    expect(trip.payment).toEqual({ status: 'authorized', amount_cents: hold, stripe_account: 'taxi' });
    expect((await paymentRow(trip.id)).authorized_cents).toBe(hold);

    await meterRanFor(trip.id, 10);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 2_000, wait_seconds: 0 } }, h.driver);
    expect(done.statusCode).toBe(200);
    const charged = done.json().payment.charged_cents;
    expect(done.json().payment.status).toBe('captured');
    expect(charged).toBeLessThan(trip.total_cents);

    const pay = await paymentRow(trip.id);
    expect(pay).toMatchObject({ status: 'captured', captured_cents: charged });
    expect(gateway.intents.get(pay.stripe_payment_intent_id)!.captured_cents).toBe(charged); // the rest of the hold is released
    // No GPS trail in this test: the phone reading is used, capped by the time the meter ran.
    const row = (await db.query(`SELECT meter, distance_m FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row.meter).toMatchObject({ source: 'device_unverified', distance_m: 2_000, device: { distance_m: 2_000 } });
    expect(row.distance_m).toBe(2_000);

    const receipt = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(receipt).toMatchObject({ total_cents: charged, estimate_total_cents: trip.total_cents, fare_basis: 'meter', meter: { distance_m: 2_000, wait_seconds: 0 }, currency: 'CAD' });
    expect(receipt.receipt_number).toBeGreaterThan(0);
    // The rider asked for a 10 % tip at booking: taxis take tips only after the ride, so none is on the fare.
    expect(receipt.lines.map((l: any) => l.code)).toEqual(['FARE', 'HST']);
    expect(receipt.lines.reduce((s: number, l: any) => s + l.amount_cents, 0)).toBe(charged);
    expect(receipt.supplier).toEqual({ name: 'Dana Driver', gst_hst_number: '123456789RT0001', qst_number: null });
    expect((await get(`/v1/trips/${trip.id}/receipt`, h.driver)).statusCode).toBe(200);
    expect((await get(`/v1/trips/${trip.id}/receipt`, h.staff)).statusCode).toBe(200);

    // The driver has no payout account yet: their share waits.
    const t = await transferRow(trip.id);
    expect(t.status).toBe('held');
    const final = (await db.query(`SELECT final_quote FROM trips WHERE id = $1`, [trip.id])).rows[0].final_quote;
    // HST on TransPo's fee is taken from the driver's share (claimable by the driver as an input tax credit).
    const feeTax = Math.round(final.driver_payout.platform_fee_cents * 0.13);
    expect(t.breakdown).toMatchObject({ platform_fee_tax_cents: feeTax, platform_fee_taxes: { HST: feeTax } });
    expect(t.amount_cents).toBe(final.fare_cents - final.driver_payout.platform_fee_cents - feeTax + final.tax_total_cents + final.tip_cents);
    expect(final.driver_payout.platform_fee_cents).toBe(Math.round(final.fare_cents * 0.2));
  });

  it('paid in cash: releases the card hold, receipt says cash, no tip, no transfer, fee owed on the trip', async () => {
    const trip = await ride();
    await meterRanFor(trip.id, 10);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 }, payment: { method: 'cash', collected_cents: 2500 } }, h.driver);
    expect(done.statusCode).toBe(200);
    expect(done.json().status).toBe('completed');
    expect(done.json().payment.status).toBe('cash');
    const pay = await paymentRow(trip.id);
    expect(pay.status).toBe('cancelled');
    expect(gateway.intents.get(pay.stripe_payment_intent_id)!.captured_cents ?? 0).toBe(0);
    const row = (await db.query(`SELECT payment_method, cash_collected_cents, charged_cents, platform_fee_cents FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row).toMatchObject({ payment_method: 'cash', cash_collected_cents: 2500 });
    expect(row.platform_fee_cents).toBeGreaterThan(0);
    const receipt = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(receipt).toMatchObject({ payment_method: 'cash', paid_in_app: false, tip_allowed: false, fare_basis: 'meter', total_cents: row.charged_cents });
    expect((await db.query(`SELECT count(*)::int AS n FROM driver_transfers WHERE trip_id = $1`, [trip.id])).rows[0].n).toBe(0);
    const staff = (await get(`/v1/admin/trips/${trip.id}`, h.staff)).json();
    expect(staff.cash).toEqual({ collected_cents: 2500, fee_owed_cents: row.platform_fee_cents });
  });

  it('booked in cash: no saved card needed, no hold, and the plain "end of ride" button records the meter as cash', async () => {
    const listCards = gateway.listCards;
    gateway.listCards = async () => []; // a rider who never saved a card
    try {
      expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, payment_method: 'card' }, h.rider)).json().error).toBe('no_payment_method');
      const parcel = { size: 'small', weight_kg: 1, recipient_name: 'Rae', recipient_phone: '+18195550677' };
      const box = await post('/v1/trips', { service_type: 'parcel', pickup: PARLIAMENT, dropoff: LANSDOWNE, payment_method: 'cash', parcel }, h.rider);
      expect([box.statusCode, box.json().error]).toEqual([400, 'cash_taxi_only']);
      expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, payment_method: 'cash', promo_code: 'ANY123' }, h.rider)).json().error).toBe('promo_card_only');

      const trip = await ride('in_progress', { payment_method: 'cash' });
      expect(trip.payment).toBeUndefined();
      expect(await paymentRow(trip.id)).toBeUndefined();
      expect((await get(`/v1/admin/trips/${trip.id}`, h.staff)).json().cash).toBeNull(); // nothing collected yet
      await meterRanFor(trip.id, 10);
      const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 } }, h.driver);
      expect(done.json()).toMatchObject({ status: 'completed', pay_cash: true, payment: { status: 'cash' } });
      const row = (await db.query(`SELECT payment_method, cash_collected_cents, charged_cents FROM trips WHERE id = $1`, [trip.id])).rows[0];
      expect(row).toEqual({ payment_method: 'cash', cash_collected_cents: done.json().payment.charged_cents, charged_cents: done.json().payment.charged_cents });
      expect((await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json()).toMatchObject({ payment_method: 'cash', paid_in_app: false, tip_allowed: false, total_cents: row.charged_cents });
      expect((await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 300 }, h.rider)).json().error).toBe('tip_needs_card_payment');
      expect(await transferRow(trip.id)).toBeUndefined();
    } finally {
      gateway.listCards = listCards;
    }
  });

  it('booked in cash for later: goes to dispatch at its time without a card', async () => {
    const listCards = gateway.listCards;
    gateway.listCards = async () => [];
    try {
      const at = new Date(Date.now() + 3 * 3600_000).toISOString();
      const res = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, payment_method: 'cash', scheduled_for: at }, h.rider);
      expect(res.statusCode).toBe(201);
      const now = await post(`/v1/admin/scheduled/${res.json().id}/dispatch-now`, { reason: 'test' }, h.staff);
      expect(now.json().result).toBe('dispatching');
      expect(await paymentRow(res.json().id)).toBeUndefined();
    } finally { gateway.listCards = listCards; }
  });

  it('booked in cash: a driver who turned cash off gets no offer', async () => {
    await db.query(`UPDATE drivers SET accept_cash = false WHERE id = $1`, [DRIVER]);
    try {
      const driver = await driverOnline();
      const trip = (await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, payment_method: 'cash' }, h.rider)).json();
      await app.live.dispatcher.settle();
      expect(driver.msgs.some((m) => m.type === 'offer')).toBe(false);
      const t = (await db.query(`SELECT status, dispatch_diagnosis FROM trips WHERE id = $1`, [trip.id])).rows[0];
      expect(t.status).toBe('unfulfilled');
      expect(t.dispatch_diagnosis.drivers.find((d: any) => d.driver_id === DRIVER).issue).toBe('no_cash');
    } finally { await db.query(`UPDATE drivers SET accept_cash = true WHERE id = $1`, [DRIVER]); }
  });

  it('takes a promo code off the charge, never more than TransPo fee, and leaves the driver pay unchanged', async () => {
    const made = await post('/v1/admin/promos', { code: 'paytest50', kind: 'percent', value: 50, description: 'Moitié prix' }, h.staff);
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ code: 'PAYTEST50', per_rider_limit: 1, active: true });
    expect((await post('/v1/admin/promos', { code: 'PAYTEST50', kind: 'amount', value: 500 }, h.staff)).statusCode).toBe(409);
    const check = await post('/v1/promos/check', { code: ' paytest50 ', service_type: 'taxi', total_cents: 2000, fee_cents: 400 }, h.rider);
    expect(check.json()).toMatchObject({ code: 'PAYTEST50', estimated_discount_cents: 400 });
    expect((await post('/v1/promos/check', { code: 'NOPE123' }, h.rider)).json().error).toBe('promo_not_found');

    const trip = await ride('in_progress', { promo_code: 'paytest50' });
    await meterRanFor(trip.id, 10);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 } }, h.driver);
    expect(done.json().payment.status).toBe('captured');
    const row = (await db.query(`SELECT final_quote, charged_cents, promo_discount_cents FROM trips WHERE id = $1`, [trip.id])).rows[0];
    const fee = row.final_quote.driver_payout.platform_fee_cents;
    // 50 % of the total is more than TransPo's 20 % fee: the discount stops at the fee.
    expect(row.promo_discount_cents).toBe(fee);
    expect(row.charged_cents).toBe(row.final_quote.total_cents - fee);
    expect((await paymentRow(trip.id)).captured_cents).toBe(row.charged_cents);
    const t = await transferRow(trip.id);
    const f = row.final_quote;
    expect(t.amount_cents).toBe(f.fare_cents - fee - Math.round(fee * 0.13) + f.tax_total_cents + f.tip_cents);
    const receipt = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(receipt.promo).toEqual({ code: 'PAYTEST50', discount_cents: fee });
    expect(receipt.lines.at(-1)).toMatchObject({ code: 'PROMO', amount_cents: -fee, label_fr: 'Promotion' });
    expect(receipt.lines.reduce((s: number, l: any) => s + l.amount_cents, 0)).toBe(row.charged_cents);
    // Once per rider by default.
    expect((await post('/v1/promos/check', { code: 'PAYTEST50' }, h.rider)).json().error).toBe('promo_already_used');
    const list = (await get('/v1/admin/promos', h.staff)).json().promos.find((p: any) => p.code === 'PAYTEST50');
    expect(list).toMatchObject({ uses: 1, given_cents: fee });
    // TransPo's net revenue in the accounting summary is its fee less the promo.
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
    const next = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
    const sum = (await get(`/v1/admin/accounting/summary?from=${day}&to=${next}`, h.staff)).json();
    expect(sum.total.promo_cents).toBeGreaterThanOrEqual(fee);
  });

  it('keeps a promo code for later when the ride is paid in cash, and refuses it on a turned-off code', async () => {
    const made = (await post('/v1/admin/promos', { code: 'PAYTEST5', kind: 'amount', value: 500 }, h.staff)).json();
    const trip = await ride('in_progress', { promo_code: 'PAYTEST5' });
    await meterRanFor(trip.id, 10);
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 }, payment: { method: 'cash' } }, h.driver);
    expect((await db.query(`SELECT promo_discount_cents FROM trips WHERE id = $1`, [trip.id])).rows[0].promo_discount_cents).toBeNull();
    expect((await post('/v1/promos/check', { code: 'PAYTEST5' }, h.rider)).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: `/v1/admin/promos/${made.id}`, payload: { active: false }, headers: h.staff })).json().active).toBe(false);
    expect((await post('/v1/promos/check', { code: 'PAYTEST5' }, h.rider)).json().error).toBe('promo_inactive');
    const res = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, promo_code: 'PAYTEST5' }, h.rider);
    expect(res.json().error).toBe('promo_inactive');
  });

  it('makes a batch of unique single-use random codes, exports them as CSV, and turns the batch off', async () => {
    const res = await post('/v1/admin/promo-batches', {
      name: 'paytest-noel', count: 300, prefix: 'paytest', kind: 'amount', value: 500, service_type: 'parcel', description: '5 $ sur une livraison',
    }, h.staff);
    expect(res.statusCode).toBe(201);
    const { batch, codes } = res.json();
    expect(codes).toHaveLength(300);
    expect(new Set(codes).size).toBe(300);
    for (const c of codes) expect(c).toMatch(/^PAYTEST-[A-HJKMNP-Z2-9]{8}$/);
    const rows = (await db.query(`SELECT max_uses, per_rider_limit, service_type, active FROM promo_codes WHERE batch_id = $1`, [batch.id])).rows;
    expect(rows).toHaveLength(300);
    expect(rows.every((r) => r.max_uses === 1 && r.per_rider_limit === 1 && r.service_type === 'parcel' && r.active)).toBe(true);
    // Delivery only: refused on a taxi ride, fine on a delivery, then used up once booked.
    const code = codes[0];
    expect((await post('/v1/promos/check', { code, service_type: 'taxi' }, h.rider)).json().error).toBe('promo_wrong_service');
    expect((await post('/v1/promos/check', { code: code.toLowerCase(), service_type: 'parcel', total_cents: 2000, fee_cents: 400 }, h.rider)).json())
      .toMatchObject({ code, estimated_discount_cents: 400 });
    const parcel = await post('/v1/trips', {
      service_type: 'parcel', pickup: PARLIAMENT, dropoff: LANSDOWNE, promo_code: code,
      parcel: { size: 'small', weight_kg: 1, recipient_name: 'Marie', recipient_phone: '819-555-0100' },
    }, h.rider);
    expect(parcel.statusCode).toBe(201);
    // No courier online in this test: keep the delivery on so the code stays used (an unfulfilled one gives it back).
    await db.query(`UPDATE trips SET status = 'matched' WHERE id = $1`, [parcel.json().id]);
    expect((await db.query(`SELECT p.code FROM trips t JOIN promo_codes p ON p.id = t.promo_code_id WHERE t.id = $1`, [parcel.json().id])).rows[0].code).toBe(code);
    expect((await post('/v1/promos/check', { code, service_type: 'parcel' }, h.rider)).json().error).toBe('promo_used_up');
    // The batch is one line in the list, not 300.
    const list = (await get('/v1/admin/promos', h.staff)).json();
    expect(list.promos.some((p: any) => p.code.startsWith('PAYTEST-'))).toBe(false);
    expect(list.batches.find((b: any) => b.id === batch.id)).toMatchObject({ name: 'paytest-noel', size: 300, used_codes: 1, active: true, kind: 'amount', value: 500, service_type: 'parcel' });
    // CSV: one line per code, the used one marked.
    const csv = await app.inject({ method: 'GET', url: `/v1/admin/promo-batches/${batch.id}/codes?format=csv`, headers: h.staff });
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.body.trim().split('\n');
    expect(lines[0]).toBe('code,discount,max_discount,service,ends,used,active');
    expect(lines).toHaveLength(301);
    expect(lines.find((l) => l.startsWith(code))).toBe(`${code},$5.00,,delivery,,yes,yes`);
    // Turn the whole batch off.
    const off = await app.inject({ method: 'PATCH', url: `/v1/admin/promo-batches/${batch.id}`, payload: { active: false }, headers: h.staff });
    expect(off.json().updated).toBe(300);
    expect((await post('/v1/promos/check', { code: codes[1], service_type: 'parcel' }, h.rider)).json().error).toBe('promo_inactive');
    expect((await post('/v1/admin/promo-batches', { name: 'paytest-x', count: 5001, kind: 'percent', value: 10 }, h.staff)).statusCode).toBe(400);
  });

  it('generates one random single-use code on demand, for taxi and delivery', async () => {
    const res = await post('/v1/admin/promos', { kind: 'percent', value: 10, description: 'paytest-random' }, h.staff);
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect(p).toMatchObject({ max_uses: 1, per_rider_limit: 1, service_type: null, batch_id: null });
    expect((await post('/v1/promos/check', { code: p.code, service_type: 'taxi' }, h.rider)).statusCode).toBe(200);
    expect((await post('/v1/promos/check', { code: p.code, service_type: 'parcel' }, h.rider)).statusCode).toBe(200);
  });

  it('charges a meter above the hold: the hold in full, the rest as a second charge, and pays the driver from both', async () => {
    const trip = await ride();
    await meterRanFor(trip.id, 40);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 25_000, wait_seconds: 900 } }, h.driver);
    const owed = (await db.query(`SELECT charged_cents FROM trips WHERE id = $1`, [trip.id])).rows[0].charged_cents;
    const fare = await paymentRow(trip.id), extra = await paymentRow(trip.id, 'fare_extra');
    expect(owed).toBeGreaterThan(fare.authorized_cents);
    expect(fare).toMatchObject({ status: 'captured', captured_cents: fare.authorized_cents });
    expect(extra).toMatchObject({ status: 'captured', captured_cents: owed - fare.authorized_cents });
    expect(done.json().payment).toMatchObject({ status: 'captured', charged_cents: owed, extra_status: 'captured' });
    expect((await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json()).toMatchObject({ total_cents: owed, fare_basis: 'meter' });

    const final = (await db.query(`SELECT final_quote FROM trips WHERE id = $1`, [trip.id])).rows[0].final_quote;
    const share = final.fare_cents - final.driver_payout.platform_fee_cents - Math.round(final.driver_payout.platform_fee_cents * 0.13) + final.tax_total_cents + final.tip_cents;
    const a = await transferRow(trip.id), b = await transferRow(trip.id, 'fare_extra');
    expect(a.amount_cents).toBeLessThanOrEqual(fare.captured_cents);
    expect(a.amount_cents + (b?.amount_cents ?? 0)).toBe(share);
  });

  it('cuts a phone meter down to what the GPS trail supports', async () => {
    const trip = await ride();
    // The driver app prices its live meter with the trip's own tariff and taxes.
    const rates = (await get(`/v1/trips/${trip.id}/meter`, h.driver)).json();
    expect(rates).toMatchObject({ trip_id: trip.id, operator_type: 'taxi', tariff: { service_type: 'taxi' }, tax_rules: { components: [expect.objectContaining({ code: 'HST' })] } });
    expect(rates.started_at).toBeTruthy();
    expect((await get(`/v1/trips/${trip.id}/meter`, h.rider)).statusCode).toBe(403);
    await meterRanFor(trip.id, 10);
    // The server recorded about 3.3 km of driving (24 km/h) during those 10 minutes.
    await db.query(
      `INSERT INTO trip_locations (trip_id, driver_id, point, recorded_at)
       SELECT $1, $2, ST_SetSRID(ST_MakePoint(-75.70, 45.40 + i * 0.0003), 4326)::geography, now() - interval '9 minutes' + i * interval '5 seconds'
         FROM generate_series(0, 100) AS i`, [trip.id, DRIVER]);
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 12_000, wait_seconds: 60 } }, h.driver);
    const m = (await db.query(`SELECT meter FROM trips WHERE id = $1`, [trip.id])).rows[0].meter;
    expect(m.source).toBe('device_adjusted');
    expect(m.trail.distance_m).toBeGreaterThan(3_200);
    expect(m.trail.distance_m).toBeLessThan(3_450);
    expect(m.distance_m).toBe(Math.round(m.trail.distance_m * 1.15 + 500));
    expect(m.device).toEqual({ distance_m: 12_000, wait_seconds: 60 });
  });

  // ---------------------------------------------------------------- payouts
  it('pays held earnings once the driver finishes Stripe onboarding', async () => {
    const before = (await get('/v1/drivers/me/payouts', h.driver)).json();
    expect(before).toMatchObject({ account: null, ready: false, sent_cents: 0 });
    expect(before.held_cents).toBeGreaterThan(0);
    expect(before.cash_due_cents).toBeGreaterThan(0); // TransPo's part of the cash rides above

    const link = (await post('/v1/drivers/me/payouts/onboarding', {}, h.driver)).json();
    expect(link.url).toContain('connect.stripe.test/setup/acct_fake_');
    expect((await post('/v1/drivers/me/payouts/dashboard', {}, h.driver)).statusCode).toBe(409); // not finished yet

    const acct = (await db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [DRIVER])).rows[0].stripe_account_id;
    const status = gateway.completeOnboarding(acct);
    const res = await webhook({ id: 'evt_test_account_1', type: 'account.updated', account: status });
    expect(res.json()).toEqual({ received: true, duplicate: false });
    expect((await webhook({ id: 'evt_test_account_1', type: 'account.updated', account: status })).json().duplicate).toBe(true);

    const after = (await get('/v1/drivers/me/payouts', h.driver)).json();
    expect(after).toMatchObject({ ready: true, held_cents: 0, sent_cents: before.held_cents - before.cash_due_cents, cash_due_cents: 0, destination: { kind: 'bank_account', name: 'TD Canada Trust', last4: '6789' } });
    const sent = (await db.query(`SELECT * FROM driver_transfers WHERE driver_id = $1`, [DRIVER])).rows;
    for (const t of sent) {
      const ft = gateway.transfers.get(t.stripe_transfer_id)!;
      expect(ft).toMatchObject({ account_id: acct, amount_cents: t.amount_cents - t.cash_offset_cents });
      expect(ft.source_charge_id).toMatch(/^ch_fake_/);
    }
    expect((await post('/v1/drivers/me/payouts/dashboard', {}, h.driver)).json().url).toContain('/express/');
  });

  it('rejects webhooks with a bad signature', async () => {
    expect((await webhook({ id: 'evt_test_x', type: 'ignored', raw_type: 'x' }, 'forged')).statusCode).toBe(400);
  });

  // ---------------------------------------------------------------- tips and refunds
  it('takes a tip after the trip and passes all of it to the driver', async () => {
    const trip = await ride();
    expect((await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 500 }, h.rider)).json().error).toBe('trip_not_completed');
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, h.driver);
    // The rider sees the final (meter) amount and is offered a tip, as the fare was paid by card.
    const ended = (await get(`/v1/trips/${trip.id}`, h.rider)).json();
    expect(ended).toMatchObject({ status: 'completed', final_cents: (await paymentRow(trip.id)).captured_cents, tip_allowed: true });
    const tip = await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 500 }, h.rider);
    expect(tip.statusCode).toBe(201);
    expect(tip.json()).toMatchObject({ status: 'captured', amount_cents: 500 });
    expect((await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 500 }, h.rider)).json().error).toBe('already_tipped');
    expect(await transferRow(trip.id, 'tip')).toMatchObject({ amount_cents: 500, status: 'sent' });
    expect((await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json().tip_after_trip_cents).toBe(500);
    expect((await get(`/v1/trips/${trip.id}`, h.rider)).json().tip_allowed).toBe(false);
  });

  it('offers no in-app tip when the fare was not paid in the app', async () => {
    const trip = await ride();
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, h.driver);
    // As for a ride paid in cash: no card charge for the fare.
    await db.query(`DELETE FROM driver_transfers WHERE trip_id = $1`, [trip.id]);
    await db.query(`DELETE FROM payments WHERE trip_id = $1`, [trip.id]);
    expect((await get(`/v1/trips/${trip.id}`, h.rider)).json().tip_allowed).toBe(false);
    const tip = await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 500 }, h.rider);
    expect(tip.statusCode).toBe(409);
    expect(tip.json().error).toBe('tip_needs_card_payment');
  });

  it('refunds part of a fare and takes the same share back from the driver', async () => {
    const trip = await ride();
    await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, h.driver);
    const pay = await paymentRow(trip.id);
    const tr = await transferRow(trip.id);
    expect(tr.status).toBe('sent');

    expect((await post(`/v1/admin/trips/${trip.id}/refunds`, { reason: 'test' }, h.rider)).statusCode).toBe(403);
    const half = Math.floor(pay.captured_cents / 2);
    const r = await post(`/v1/admin/trips/${trip.id}/refunds`, { amount_cents: half, reason: 'Driver took a longer route' }, h.staff);
    expect(r.statusCode).toBe(201);
    const expected = Math.round((tr.amount_cents * half) / pay.captured_cents);
    expect(r.json()).toMatchObject({ amount_cents: half, reversal_cents: expected, status: 'succeeded' });
    expect(gateway.transfers.get(tr.stripe_transfer_id)!.reversed_cents).toBe(expected);

    const tooMuch = await post(`/v1/admin/trips/${trip.id}/refunds`, { amount_cents: pay.captured_cents, reason: 'again' }, h.staff);
    expect(tooMuch.statusCode).toBe(400);
    expect(tooMuch.json()).toEqual({ error: 'refund_exceeds_charge', refundable_cents: pay.captured_cents - half });

    // Rest refunded, platform absorbs it this time.
    const rest = (await post(`/v1/admin/trips/${trip.id}/refunds`, { reason: 'Goodwill', reverse_driver: false }, h.staff)).json();
    expect(rest).toMatchObject({ amount_cents: pay.captured_cents - half, reversal_cents: 0 });

    const receipt = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(receipt.refunds).toHaveLength(2);
    expect(receipt.net_paid_cents).toBe(0);
    const summary = (await get(`/v1/admin/trips/${trip.id}/payments`, h.staff)).json();
    expect(summary.payments[0]).toMatchObject({ kind: 'fare', refunded_cents: pay.captured_cents });
  });

  it('cash rides count for the driver\'s share, and TransPo\'s part comes off the next card payout, never off tips', async () => {
    const due = async () => (await get('/v1/drivers/me/payouts', h.driver)).json().cash_due_cents as number;
    // Accounting: what TransPo owes this driver (negative = the driver owes TransPo).
    const books = async () => {
      const d = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      return (await get(`/v1/admin/accounting/drivers/${DRIVER}/statement?from=${d(-2)}&to=${d(2)}`, h.staff)).json().totals.owed_cents as number;
    };
    expect(await due()).toBe(0);
    const owed = await books();
    const cash = await ride('in_progress', { payment_method: 'cash' });
    await meterRanFor(cash.id, 10);
    const charged = (await post(`/v1/trips/${cash.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 } }, h.driver)).json().payment.charged_cents;
    await db.query(`UPDATE trips SET cash_collected_cents = charged_cents + 200 WHERE id = $1`, [cash.id]); // the rider left $2
    const row = (await db.query(`SELECT platform_fee_cents, cash_due_cents FROM trips WHERE id = $1`, [cash.id])).rows[0];
    // Ontario, the driver files the HST: TransPo's part is its fee and the HST on it.
    expect(row.cash_due_cents).toBe(row.platform_fee_cents + Math.round(row.platform_fee_cents * 0.13));
    expect(await due()).toBe(row.cash_due_cents);
    expect(await books()).toBe(owed - row.cash_due_cents);

    const one = (await get(`/v1/drivers/me/trips/${cash.id}`, h.driver)).json();
    expect(one.earnings.total_cents).toBe(charged + 200 - row.cash_due_cents);
    expect(one.earnings.lines.reduce((n: number, l: any) => n + l.amount_cents, 0)).toBe(one.earnings.total_cents);
    expect(one.earnings.lines).toContainEqual({ code: 'tip', amount_cents: 200 });
    expect(one.cash).toEqual({ collected_cents: charged + 200, due_cents: row.cash_due_cents });
    const day = (await get('/v1/drivers/me/earnings/period?period=day', h.driver)).json();
    expect(day.cash.to_pay_cents).toBe(day.total_cents - day.cash.collected_cents);
    expect(day.bars).toEqual([]);

    // The next card ride: its payout is smaller by exactly that part; the driver's earnings on it are not.
    const card = await ride();
    await post(`/v1/trips/${card.id}/status`, { status: 'completed' }, h.driver);
    const tr = await transferRow(card.id);
    expect(tr).toMatchObject({ status: 'sent', cash_offset_cents: row.cash_due_cents });
    expect(gateway.transfers.get(tr.stripe_transfer_id)!.amount_cents).toBe(tr.amount_cents - row.cash_due_cents);
    expect((await get(`/v1/drivers/me/trips/${card.id}`, h.driver)).json().earnings.total_cents).toBe(tr.amount_cents);
    expect(await due()).toBe(0);
    expect(await books()).toBe(owed);

    // A full refund takes back all Stripe was sent; the part kept for the cash ride is owed again.
    const refund = await post(`/v1/admin/trips/${card.id}/refunds`, { reason: 'test' }, h.staff);
    expect(refund.json()).toMatchObject({ reversal_cents: tr.amount_cents });
    expect(gateway.transfers.get(tr.stripe_transfer_id)!.reversed_cents).toBe(tr.amount_cents - row.cash_due_cents);
    expect(await due()).toBe(row.cash_due_cents);
    expect(await books()).toBe(owed - row.cash_due_cents);

    // More cash owed than the card ride pays: only that ride's payout is kept, the tip goes through in full.
    await db.query(`UPDATE trips SET cash_due_cents = cash_due_cents + 100000 WHERE id = $1`, [cash.id]);
    const small = await ride();
    await post(`/v1/trips/${small.id}/status`, { status: 'completed' }, h.driver);
    const all = await transferRow(small.id);
    expect(all).toMatchObject({ status: 'sent', stripe_transfer_id: null, cash_offset_cents: all.amount_cents });
    expect((await post(`/v1/trips/${small.id}/tip`, { amount_cents: 500 }, h.rider)).statusCode).toBe(201);
    const tip = await transferRow(small.id, 'tip');
    expect(gateway.transfers.get(tip.stripe_transfer_id)!.amount_cents).toBe(500);
    expect(await due()).toBe(row.cash_due_cents + 100000 - all.amount_cents);
    await db.query(`UPDATE trips SET cash_due_cents = 0 WHERE id = $1`, [cash.id]);
  });

  // ---------------------------------------------------------------- holds released, declines, 3-D Secure
  it('releases the hold when the rider cancels', async () => {
    const trip = await ride('matched');
    expect((await post(`/v1/trips/${trip.id}/cancel`, {}, h.rider)).statusCode).toBe(200);
    expect((await paymentRow(trip.id)).status).toBe('cancelled');
  });

  it('releases the hold when no driver takes the trip', async () => {
    const res = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider);
    await app.live.dispatcher.settle();
    expect((await db.query(`SELECT status FROM trips WHERE id = $1`, [res.json().id])).rows[0].status).toBe('unfulfilled');
    await new Promise((r) => setTimeout(r, 50));
    expect((await paymentRow(res.json().id)).status).toBe('cancelled');
  });

  it('cancels the booking when the card is declined', async () => {
    const declined = (await post('/v1/payments/methods/test-card', { payment_method: 'pm_card_chargeDeclined' }, h.rider)).json().find((c: any) => c.last4 === '0002');
    await post(`/v1/payments/methods/${declined.id}/default`, {}, h.rider);
    const res = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider);
    expect(res.statusCode).toBe(402);
    expect(res.json()).toMatchObject({ error: 'payment_declined', status: 'failed', failure_code: 'generic_decline' });
    expect((await db.query(`SELECT status FROM trips WHERE id = $1`, [res.json().trip_id])).rows[0].status).toBe('cancelled');
    await app.inject({ method: 'DELETE', url: `/v1/payments/methods/${declined.id}`, headers: h.rider });
  });

  it('waits for 3-D Secure before offering the trip to drivers', async () => {
    const card = (await post('/v1/payments/methods/test-card', { payment_method: 'pm_card_threeDSecure2Required' }, h.rider)).json().find((c: any) => c.last4 === '3155');
    await post(`/v1/payments/methods/${card.id}/default`, {}, h.rider);
    const driver = await driverOnline();
    const res = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider);
    expect(res.statusCode).toBe(201);
    const trip = res.json();
    expect(trip.payment).toMatchObject({ status: 'requires_action', client_secret: expect.stringContaining('_secret') });
    await new Promise((r) => setTimeout(r, 200));
    expect(driver.msgs.filter((m) => m.type === 'offer')).toHaveLength(0);

    // The app runs 3-D Secure with the client secret, then confirms.
    gateway.completeAction((await paymentRow(trip.id)).stripe_payment_intent_id);
    const ok = await post(`/v1/trips/${trip.id}/payment/confirm`, {}, h.rider);
    expect(ok.json()).toMatchObject({ status: 'authorized' });
    const offer = await driver.next((m) => m.type === 'offer');
    expect(offer.trip.id).toBe(trip.id);
    await app.inject({ method: 'DELETE', url: `/v1/payments/methods/${card.id}`, headers: h.rider });
  });

  it('marks disputed payments from the webhook', async () => {
    const pay = (await db.query(`SELECT p.* FROM payments p JOIN trips t ON t.id = p.trip_id WHERE t.customer_id = $1 AND p.status = 'captured' AND p.kind = 'fare' LIMIT 1`, [RIDER])).rows[0];
    await webhook({ id: 'evt_test_dispute_1', type: 'dispute.created', payment_intent_id: pay.stripe_payment_intent_id, charge_id: pay.stripe_charge_id });
    expect((await paymentRow(pay.trip_id)).disputed).toBe(true);
  });

  it('validates driver tax numbers', async () => {
    const bad = await app.inject({ method: 'PUT', url: '/v1/drivers/me/tax-numbers', payload: { gst_hst_number: '12345' }, headers: h.driver });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'PUT', url: '/v1/drivers/me/tax-numbers', payload: { qst_number: '1234567890tq0001' }, headers: h.driver });
    expect(ok.json()).toEqual({ gst_hst_number: '123456789RT0001', qst_number: '1234567890TQ0001' });
  });

  it('answers 503 on payment routes when payments are off', async () => {
    const off = buildApp({ db: createPool(url), payments: null, auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} } } });
    expect((await off.inject({ method: 'GET', url: '/v1/payments/config' })).json()).toEqual({ enabled: false, provider: null, publishable_key: null, accounts: [] });
    expect((await off.inject({ method: 'GET', url: '/v1/payments/methods' })).statusCode).toBe(503);
    await off.close();
  });
});

describe('payments config', () => {
  it('is off without a Stripe key, and refuses live keys unless allowed', () => {
    expect(paymentsConfigFromEnv({})).toBeNull();
    expect(paymentsConfigFromEnv({ STRIPE_SECRET_KEY: 'sk_test_123' })!.gateway.name).toBe('stripe');
    expect(() => paymentsConfigFromEnv({ STRIPE_SECRET_KEY: 'sk_live_123' })).toThrow(/live key/);
    expect(paymentsConfigFromEnv({ STRIPE_SECRET_KEY: 'sk_live_123', STRIPE_ALLOW_LIVE: '1' })!.gateway.name).toBe('stripe');
    expect(() => paymentsConfigFromEnv({ NODE_ENV: 'production' })).toThrow(/PAYMENTS_PROVIDER=stripe/);
    expect(() => paymentsConfigFromEnv({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_test_1' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(paymentsConfigFromEnv({ PAYMENTS_PROVIDER: 'fake' })!.gateway.name).toBe('fake');
  });
});
