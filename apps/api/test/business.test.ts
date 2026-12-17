// Business accounts (company orders taxis, monthly invoice) against PostgreSQL + PostGIS with the
// in-memory FakeGateway. Run with DATABASE_URL set; skipped otherwise. Ids end in bb*, phones +1x5550881-2.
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

const RIDER = '10000000-0000-0000-0000-0000000000bb';
const DRIVER_USER = '10000000-0000-0000-0000-0000000000bc';
const STAFF = '10000000-0000-0000-0000-0000000000bd';
const DRIVER = '20000000-0000-0000-0000-0000000000bb';
const PHONES = { rider: '+18195550881', driver: '+16135550882' };
const STAFF_EMAIL = 'business-staff@transpo.test';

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

describe.skipIf(!url)('business accounts (PostGIS + fake Stripe)', () => {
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
  async function ride(extra: object, until: 'matched' | 'in_progress' = 'in_progress') {
    const driver = await driverOnline();
    const res = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, ...extra }, h.rider);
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
    await db.query(`DELETE FROM business_accounts WHERE billing_email LIKE '%@business.test'`);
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


  const admin = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) =>
    app.inject({ method, url: path, headers: h.staff, ...(payload ? { payload } : {}) });
  let acct = '';

  it('admin creates a business account and links a rider by phone', async () => {
    const res = await admin('POST', '/v1/admin/business-accounts', { name: 'Hôtel Test', billing_email: 'ap@business.test', qst_number: '1234567890TQ0001', require_reference: true });
    expect(res.statusCode).toBe(201);
    acct = res.json().id;
    expect((await admin('POST', `/v1/admin/business-accounts/${acct}/members`, { phone: '(819) 555-0881' })).statusCode).toBe(201);
    expect((await admin('POST', `/v1/admin/business-accounts/${acct}/members`, { phone: '8195550000' })).json().error).toBe('user_not_found');
    const one = (await admin('GET', `/v1/admin/business-accounts/${acct}`)).json();
    expect(one.members_list).toEqual([expect.objectContaining({ phone: PHONES.rider })]);
    expect((await get('/v1/business/me', h.rider)).json().accounts).toEqual([{ id: acct, name: 'Hôtel Test', require_reference: true }]);
    // Riders can't reach the admin routes.
    expect((await get('/v1/admin/business-accounts', h.rider)).statusCode).toBe(403);
  });

  it('books on the account without a card, needs the reference, no tip, invoice at the meter fare', async () => {
    // The rider has no card: a normal booking is refused, a company booking is not.
    expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider)).json().error).toBe('no_payment_method');
    expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, bill_to: { business_id: acct } }, h.rider)).json().error)
      .toBe('business_reference_required');
    const trip = await ride({ bill_to: { business_id: acct, reference: 'Room 204' }, passenger_contacts: [{ name: 'Guest Smith', phone: '+16135550100' }] });
    expect(trip).toMatchObject({ payment_method: 'invoice', business: { id: acct, name: 'Hôtel Test' }, passenger_name: 'Guest Smith' });
    expect(await paymentRow(trip.id)).toBeUndefined();
    const live = (await get(`/v1/trips/${trip.id}`, h.driver)).json();
    expect(live).toMatchObject({ billed_to: { name: 'Hôtel Test' }, passenger_contact: { name: 'Guest Smith' } });

    // The driver taps "cash" by habit: still invoiced.
    await db.query(`UPDATE trips SET started_at = now() - interval '10 minutes' WHERE id = $1`, [trip.id]);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 3_000, wait_seconds: 0 }, payment: { method: 'cash' } }, h.driver);
    expect(done.statusCode).toBe(200);
    expect(done.json().payment.status).toBe('invoice');
    const row = (await db.query(`SELECT payment_method, charged_cents, platform_fee_cents, invoice_driver_cents, final_quote FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row.payment_method).toBe('invoice');
    expect(row.charged_cents).toBe(done.json().payment.charged_cents);
    expect(row.invoice_driver_cents).toBeGreaterThan(0);
    expect(row.invoice_driver_cents).toBeLessThan(row.charged_cents);
    expect(await transferRow(trip.id)).toBeUndefined();

    const receipt = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(receipt).toMatchObject({ payment_method: 'invoice', tip_allowed: false, total_cents: row.charged_cents });
    expect((await post(`/v1/trips/${trip.id}/tip`, { amount_cents: 300 }, h.rider)).statusCode).toBe(409);

    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit' }).format(new Date());
    const inv = (await admin('GET', `/v1/admin/business-accounts/${acct}/invoice?month=${month}`)).json();
    expect(inv.lines).toEqual([expect.objectContaining({ trip_id: trip.id, reference: 'Room 204', passenger: 'Guest Smith', total_cents: row.charged_cents })]);
    expect(inv.totals).toMatchObject({ rides: 1, total_cents: row.charged_cents, driver_share_cents: row.invoice_driver_cents });
    expect(inv.totals.fare_cents + inv.totals.fees_cents + inv.totals.gst_cents + inv.totals.qst_cents + inv.totals.hst_cents).toBe(row.charged_cents);
    const file = await admin('GET', `/v1/admin/business-accounts/${acct}/invoice?month=${month}&format=csv`);
    expect(file.headers['content-type']).toContain('text/csv');
    expect(file.body).toContain('Room 204');
  });

  it('enforces the monthly limit, inactive accounts and membership', async () => {
    expect((await admin('PATCH', `/v1/admin/business-accounts/${acct}`, { monthly_limit_cents: 100 })).statusCode).toBe(200);
    const over = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, bill_to: { business_id: acct, reference: 'x' } }, h.rider);
    expect(over.statusCode).toBe(402);
    expect(over.json().error).toBe('business_limit_reached');
    await admin('PATCH', `/v1/admin/business-accounts/${acct}`, { monthly_limit_cents: null, active: false });
    expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, bill_to: { business_id: acct, reference: 'x' } }, h.rider)).json().error)
      .toBe('business_account_inactive');
    await admin('PATCH', `/v1/admin/business-accounts/${acct}`, { active: true });
    const member = (await admin('GET', `/v1/admin/business-accounts/${acct}`)).json().members_list[0];
    expect((await admin('DELETE', `/v1/admin/business-accounts/${acct}/members/${member.user_id}`)).statusCode).toBe(204);
    expect((await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, bill_to: { business_id: acct, reference: 'x' } }, h.rider)).json().error)
      .toBe('not_a_business_member');
  });
});
