// Two Stripe accounts: taxi rides on the main account, parcel deliveries on a separate one.
// Against PostgreSQL + PostGIS (migrated + seeded) with two in-memory FakeGateways standing in for the
// two Stripe accounts. Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { FakeGateway } from '../src/payments/fake-gateway';
import { staffLogin } from './staff-login';
import { parcelPhoto } from './parcel-photo';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };

const RIDER = '10000000-0000-0000-0000-0000000006b1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000006b2';
const STAFF = '10000000-0000-0000-0000-0000000006b3';
const DRIVER = '20000000-0000-0000-0000-0000000006b1';
const PHONES = { rider: '+18195550651', driver: '+16135550802' };
const STAFF_EMAIL = 'stripe-accounts-staff@transpo.test';
const DAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const TOMORROW = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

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

describe.skipIf(!url)('separate Stripe accounts for taxi rides and parcel deliveries', () => {
  const db = createPool(url);
  const taxiGw = new FakeGateway();
  const parcelGw = new FakeGateway({ account: 'parcel' });
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 } },
    platformFeeRate: 0.2,
    payments: {
      gateway: taxiGw, parcelGateway: parcelGw,
      accountSettings: { taxi: { label: 'Taxi Co' }, parcel: { label: 'Parcel Co', webhook_secret_set: true, connect_webhook_secret_set: false } },
      taxRemitter: 'driver', driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: null, qst_number: null },
    },
  });
  let base = '';
  const open: WebSocket[] = [];
  const h: Record<'rider' | 'driver' | 'staff', Record<string, string>> = { rider: {}, driver: {}, staff: {} };

  async function signIn(dest: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') return { authorization: `Bearer ${(await staffLogin(app, db, dest.email!)).json().access_token}` };
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...dest, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });
  const webhook = (event: object, signature: string) =>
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

  /** Books, has the driver accept and complete it. */
  async function trip(service: 'taxi' | 'parcel') {
    const driver = await driverOnline();
    const body = service === 'taxi'
      ? { service_type: 'taxi', operator_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }
      : { service_type: 'parcel', pickup: PARLIAMENT, dropoff: LANSDOWNE, parcel: { size: 'small', weight_kg: 1, recipient_name: 'Marie', recipient_phone: '8195550100' } };
    const res = await post('/v1/trips', body, h.rider);
    expect(res.statusCode).toBe(201);
    const t = res.json();
    const offer = await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: offer.trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect((await post(`/v1/trips/${t.id}/status`, { status: 'arrived' }, h.driver)).statusCode).toBe(200);
    const start = service === 'taxi' ? { status: 'in_progress' } : { status: 'picked_up', photo_key: await parcelPhoto(app, t.id, h.driver) };
    expect((await post(`/v1/trips/${t.id}/status`, start, h.driver)).statusCode).toBe(200);
    const done = await post(`/v1/trips/${t.id}/status`, service === 'taxi' ? { status: 'completed', meter: { distance_m: 5_000, wait_seconds: 60 } } : { status: 'completed', pin: t.delivery_pin, photo_key: await parcelPhoto(app, t.id, h.driver) }, h.driver);
    expect(done.json().status).toBe('completed');
    return t;
  }
  const paymentRow = async (tripId: string) => (await db.query(`SELECT * FROM payments WHERE trip_id = $1 AND kind = 'fare'`, [tripId])).rows[0];

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id = '${RIDER}'`;
    await db.query(`DELETE FROM refunds WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM driver_transfers WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM payments WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM receipts WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM parcels WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM driver_payout_accounts WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = $1`, [RIDER]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = $1`, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    await db.query(`DELETE FROM payment_events WHERE stripe_event_id LIKE 'evt_accts_%'`);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONES.rider, PHONES.driver, STAFF_EMAIL]]);
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = ANY($1) AND NOT id = ANY($2)`, [[PHONES.rider, PHONES.driver], [RIDER, DRIVER_USER]]);
    await db.query(`UPDATE users SET email = NULL WHERE lower(email) = $1 AND id <> $2`, [STAFF_EMAIL, STAFF]);
    await db.query(`INSERT INTO users (id, phone_e164, email) VALUES ($1, $4, NULL), ($2, $5, NULL), ($3, NULL, $6)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`,
      [RIDER, DRIVER_USER, STAFF, PHONES.rider, PHONES.driver, STAFF_EMAIL]);
    await db.query(`UPDATE users SET full_name = 'Paula Parcel' WHERE id = $1`, [DRIVER_USER]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [STAFF]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'both')`, [DRIVER, DRIVER_USER]);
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

  it('tells the apps there are two accounts, and keeps each rider card in its own account', async () => {
    const cfg = (await get('/v1/payments/config', {})).json();
    expect(cfg.accounts).toEqual([
      { key: 'taxi', services: ['taxi'], provider: 'fake', publishable_key: null, label: 'Taxi Co', apple_pay: false },
      { key: 'parcel', services: ['parcel'], provider: 'fake', publishable_key: null, label: 'Parcel Co', apple_pay: false },
    ]);

    // A card on the taxi account doesn't pay for deliveries.
    await post('/v1/payments/methods/test-card', {}, h.rider);
    const noParcelCard = await post('/v1/trips', { service_type: 'parcel', pickup: PARLIAMENT, dropoff: LANSDOWNE, parcel: { size: 'small', weight_kg: 1, recipient_name: 'M', recipient_phone: '8195550100' } }, h.rider);
    expect(noParcelCard.statusCode).toBe(402);
    expect(noParcelCard.json()).toMatchObject({ error: 'no_payment_method', stripe_account: 'parcel' });

    const setup = (await post('/v1/payments/setup', { account: 'parcel' }, h.rider)).json();
    expect(setup).toMatchObject({ stripe_account: 'parcel' });
    await post('/v1/payments/methods/test-card', { account: 'parcel', payment_method: 'pm_card_mastercard' }, h.rider);
    expect((await get('/v1/payments/methods?account=parcel', h.rider)).json()).toEqual([expect.objectContaining({ brand: 'mastercard', is_default: true })]);
    expect((await get('/v1/payments/methods', h.rider)).json()).toEqual([expect.objectContaining({ brand: 'visa', is_default: true })]);
    const customers = (await db.query(`SELECT stripe_account, stripe_customer_id FROM payment_customers WHERE user_id = $1 ORDER BY stripe_account`, [RIDER])).rows;
    expect(customers.map((c) => c.stripe_account)).toEqual(['parcel', 'taxi']);
    expect(parcelGw.cards.has(customers[0].stripe_customer_id)).toBe(true);
    expect(taxiGw.cards.has(customers[0].stripe_customer_id)).toBe(false);
  });

  it('charges a delivery on the parcel account and a ride on the taxi account', async () => {
    const parcel = await trip('parcel');
    const pp = await paymentRow(parcel.id);
    expect(pp).toMatchObject({ stripe_account: 'parcel', status: 'captured' });
    expect(parcelGw.intents.has(pp.stripe_payment_intent_id)).toBe(true);
    expect(taxiGw.intents.has(pp.stripe_payment_intent_id)).toBe(false);

    const ride = await trip('taxi');
    const rp = await paymentRow(ride.id);
    expect(rp).toMatchObject({ stripe_account: 'taxi', status: 'captured' });
    expect(taxiGw.intents.has(rp.stripe_payment_intent_id)).toBe(true);
    expect(parcelGw.intents.has(rp.stripe_payment_intent_id)).toBe(false);

    // Refunds go back through the account that took the money.
    const ref = await post(`/v1/admin/trips/${parcel.id}/refunds`, { amount_cents: 100, reason: 'late delivery', reverse_driver: false }, h.staff);
    expect(ref.statusCode).toBe(201);
    expect([...parcelGw.refunds.values()].some((r) => r.payment_intent_id === pp.stripe_payment_intent_id)).toBe(true);
    expect([...taxiGw.refunds.values()].some((r) => r.payment_intent_id === pp.stripe_payment_intent_id)).toBe(false);
  });

  it('has the driver set up payouts on each account, and pays each share from its own account', async () => {
    const before = (await get('/v1/drivers/me/payouts', h.driver)).json();
    expect(before.accounts.map((a: any) => a.stripe_account)).toEqual(['taxi', 'parcel']);
    for (const a of before.accounts) expect(a).toMatchObject({ account: null, ready: false, sent_cents: 0, held_cents: expect.any(Number) });
    expect(before.accounts.every((a: any) => a.held_cents > 0)).toBe(true);

    // Parcel onboarding creates the driver's account on the parcel platform only.
    expect((await post('/v1/drivers/me/payouts/onboarding', { account: 'parcel' }, h.driver)).statusCode).toBe(200);
    const rows = (await db.query(`SELECT stripe_account, stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [DRIVER])).rows;
    expect(rows).toEqual([{ stripe_account: 'parcel', stripe_account_id: expect.any(String) }]);
    expect(parcelGw.accounts.has(rows[0].stripe_account_id)).toBe(true);
    expect(taxiGw.accounts.has(rows[0].stripe_account_id)).toBe(false);

    // The parcel account's webhook (its own signing secret) finishes onboarding: only delivery earnings go out.
    const status = parcelGw.completeOnboarding(rows[0].stripe_account_id);
    const res = await webhook({ id: 'evt_accts_2', type: 'account.updated', account: status }, 'fake-parcel');
    expect(res.json()).toEqual({ received: true, duplicate: false });
    expect((await webhook({ id: 'evt_accts_3', type: 'account.updated', account: status }, 'forged')).statusCode).toBe(400);

    const after = (await get('/v1/drivers/me/payouts', h.driver)).json();
    const by = (k: string) => after.accounts.find((a: any) => a.stripe_account === k);
    expect(by('parcel')).toMatchObject({ ready: true, held_cents: 0, sent_cents: before.accounts[1].held_cents });
    expect(by('taxi')).toMatchObject({ ready: false, held_cents: before.accounts[0].held_cents, sent_cents: 0 });
    const sent = (await db.query(
      `SELECT t.stripe_transfer_id, p.stripe_account FROM driver_transfers t JOIN payments p ON p.id = t.payment_id WHERE t.driver_id = $1 AND t.status = 'sent'`, [DRIVER])).rows;
    expect(sent.length).toBeGreaterThan(0);
    for (const t of sent) {
      expect(t.stripe_account).toBe('parcel');
      expect(parcelGw.transfers.get(t.stripe_transfer_id)).toMatchObject({ account_id: rows[0].stripe_account_id });
    }
    expect(taxiGw.transfers.size).toBe(0);

    // Staff see one payout row per driver and account.
    const report = (await get(`/v1/admin/reports/payouts?from=${DAY}&to=${TOMORROW}`, h.staff)).json();
    const mine = report.drivers.filter((r: any) => r.driver_id === DRIVER);
    expect(mine.map((r: any) => [r.stripe_account, r.payouts_ready]).sort()).toEqual([['parcel', true], ['taxi', false]]);
    const onlyParcel = (await get(`/v1/admin/reports/payouts?from=${DAY}&to=${TOMORROW}&account=parcel`, h.staff)).json();
    expect(onlyParcel.drivers.every((r: any) => r.stripe_account === 'parcel')).toBe(true);
    const driverPage = (await get(`/v1/admin/drivers/${DRIVER}`, h.staff)).json();
    expect(driverPage.payout_accounts?.map((a: any) => a.stripe_account)).toEqual(['parcel']);
  });

  it('shows the driver taxi and delivery earnings apart, each with the account that pays it', async () => {
    const e = (await get('/v1/drivers/me/earnings', h.driver)).json();
    expect(e.separate_accounts).toBe(true);
    const by = (k: string) => e.services.find((x: any) => x.service === k);
    expect(by('taxi')).toMatchObject({ stripe_account: 'taxi', account_label: 'Taxi Co', sent_cents: 0 });
    expect(by('parcel')).toMatchObject({ stripe_account: 'parcel', account_label: 'Parcel Co', held_cents: 0 });
    expect(by('taxi').held_cents).toBeGreaterThan(0);
    expect(by('parcel').sent_cents).toBeGreaterThan(0);
    for (const k of ['taxi', 'parcel']) {
      expect(by(k).today.trips).toBeGreaterThan(0);
      expect(by(k).month.trips).toBeGreaterThanOrEqual(by(k).today.trips);
      // Card earnings of the month = what was transferred for this service.
      expect(by(k).month.card_cents).toBe(by(k).sent_cents + by(k).held_cents);
    }
    expect((await get('/v1/drivers/me/earnings', h.rider)).statusCode).toBe(403);
  });

  it('lists the driver\'s latest trips and the last 7 days for the Earnings tab', async () => {
    const e = (await get('/v1/drivers/me/earnings', h.driver)).json();
    const res = await get('/v1/drivers/me/trips?limit=50', h.driver);
    const r = res.json();
    expect(r.days).toHaveLength(7);
    // Today (last bar) matches the earnings card of today.
    const today = r.days[6];
    const card = e.services.reduce((a: number, x: any) => a + x.today.card_cents, 0);
    const trips = e.services.reduce((a: number, x: any) => a + x.today.trips, 0);
    expect(today.card_cents).toBe(card);
    expect(today.trips).toBe(trips);
    expect(r.trips.length).toBeGreaterThan(0);
    for (const t of r.trips) expect(['completed', 'cancelled']).toContain(t.status);
    const paid = r.trips.filter((t: any) => t.status === 'completed').reduce((a: number, t: any) => a + t.card_cents, 0);
    expect(paid).toBe(card);
    // Older page: strictly before the given time.
    const older = (await get(`/v1/drivers/me/trips?limit=1&before=${encodeURIComponent(r.trips[0].ended_at)}`, h.driver)).json();
    for (const t of older.trips) expect(t.ended_at < r.trips[0].ended_at).toBe(true);
    expect((await get('/v1/drivers/me/trips', h.rider)).statusCode).toBe(403);
  });

  it('reconciles each Stripe account on its own in the accounting pages', async () => {
    const parcel = (await get(`/v1/admin/accounting/stripe?from=${DAY}&to=${TOMORROW}&account=parcel`, h.staff)).json();
    const taxi = (await get(`/v1/admin/accounting/stripe?from=${DAY}&to=${TOMORROW}&account=taxi`, h.staff)).json();
    expect(parcel.account).toBe('parcel');
    expect(taxi.account).toBe('taxi');
    expect(parcel.accounts.map((a: any) => a.key)).toEqual(['taxi', 'parcel']);
    // Other test files leave trips paid on their own fake accounts in the same database: look at ours.
    const types = (await db.query(`SELECT id, service_type FROM trips WHERE customer_id = $1`, [RIDER])).rows;
    const ours = new Set(types.map((t) => t.id));
    for (const r of [parcel, taxi]) {
      const rows = r.rows.filter((x: any) => ours.has(x.trip_id));
      expect(rows.filter((x: any) => x.status !== 'ok')).toEqual([]);
      expect(rows.length).toBeGreaterThan(0);
    }
    const parcelCharges = new Set(parcel.rows.filter((x: any) => x.kind === 'charge').map((x: any) => x.trip_id));
    const taxiCharges = new Set(taxi.rows.filter((x: any) => x.kind === 'charge').map((x: any) => x.trip_id));
    for (const t of types) {
      if (t.service_type === 'parcel') { expect(parcelCharges.has(t.id)).toBe(true); expect(taxiCharges.has(t.id)).toBe(false); }
      else { expect(taxiCharges.has(t.id)).toBe(true); expect(parcelCharges.has(t.id)).toBe(false); }
    }
    const ledger = await get(`/v1/admin/accounting/ledger?from=${DAY}&to=${TOMORROW}&format=csv`, h.staff);
    expect(ledger.body.split('\r\n')[0]).toContain('compte_stripe');
    expect(ledger.body).toContain(',parcel\r\n');
  });

  it('shows staff which Stripe account takes which service, without keys', async () => {
    const r = (await get('/v1/admin/payments/accounts', h.staff)).json();
    expect(r.enabled).toBe(true);
    expect(r.accounts).toEqual([
      expect.objectContaining({ key: 'taxi', services: ['taxi'], label: 'Taxi Co', mode: 'fake', stripe_account_id: 'acct_fake_main', publishable_key_set: false }),
      expect.objectContaining({ key: 'parcel', services: ['parcel'], label: 'Parcel Co', mode: 'fake', stripe_account_id: 'acct_fake_parcel', webhook_secret_set: true, connect_webhook_secret_set: false }),
    ]);
    expect(JSON.stringify(r)).not.toMatch(/sk_(test|live)_/);
    expect((await get('/v1/admin/payments/accounts', h.rider)).statusCode).toBeGreaterThanOrEqual(401);
  });
});
