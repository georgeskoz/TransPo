// Pilot smoke test, end to end through the public API only, as the apps and the portal use it:
// a new driver signs up, uploads documents, staff review and approve them, the driver sets up
// payouts and goes online; a new rider adds a card, gets a quote and books; the driver gets the
// offer, accepts, drives with the meter running (GPS fixes), drops off; the rider is charged the
// checked meter, both get the receipt, the driver's share is paid out, and staff refund the ride.
// The only database writes are clean-up and backdating "start trip" by a few minutes.
// Stripe is the in-memory FakeGateway. Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { FakeGateway } from '../src/payments/fake-gateway';
import { staffLogin } from './staff-login';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 2_000, duration_s: 300 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };
const PHONES = { rider: '+18195550751', driver: '+18195550752' };
const STAFF_EMAIL = 'smoke-staff@transpo.test';
const OTTAWA_DOCS = ['on_class_g_license', 'ottawa_vfh_driver_license', 'accessible_taxi_training', 'vulnerable_sector_check', 'driving_abstract', 'mto_safety_cert', 'liability_insurance_2m'];
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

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

describe.skipIf(!url)('pilot smoke test: sign-up to refund', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 3 } },
    platformFeeRate: 0.1,
    payments: {
      gateway, taxRemitter: 'driver', driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    },
  });
  let base = '';
  const open: WebSocket[] = [];
  const h: Record<'rider' | 'driver' | 'staff', Record<string, string>> = { rider: {}, driver: {}, staff: {} };
  let token = { rider: '', driver: '' };

  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });
  const put = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'PUT', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });

  async function signIn(dest: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, dest.email!);
      expect(res.statusCode).toBe(200);
      return res.json().access_token as string;
    }
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...dest, role } });
    expect(start.statusCode).toBeLessThan(300);
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    expect(res.statusCode).toBe(200);
    return res.json().access_token as string;
  }
  function live(access: string) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${access}`]);
    open.push(ws);
    return new Client(ws);
  }

  /** Earlier runs: remove what they left behind for these test phones and email. */
  async function cleanup() {
    const users = (await db.query(`SELECT id FROM users WHERE phone_e164 = ANY($1) OR lower(email) = $2`, [Object.values(PHONES), STAFF_EMAIL])).rows.map((r) => r.id);
    if (!users.length) return;
    const trips = (await db.query(`SELECT t.id FROM trips t LEFT JOIN drivers d ON d.id = t.driver_id WHERE t.customer_id = ANY($1) OR d.user_id = ANY($1)`, [users])).rows.map((r) => r.id);
    for (const t of ['refunds', 'driver_transfers', 'payments', 'receipts', 'trip_locations', 'qc_sales_transactions']) {
      await db.query(`DELETE FROM ${t} WHERE trip_id = ANY($1)`, [trips]).catch(() => undefined);
    }
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    const drivers = (await db.query(`SELECT id FROM drivers WHERE user_id = ANY($1)`, [users])).rows.map((r) => r.id);
    await db.query(`DELETE FROM driver_payout_accounts WHERE driver_id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = ANY($1)`, [users]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONES), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    // Staff are added by an operator (scripts/add-staff.mjs), never through the API.
    const staff = (await db.query(
      `INSERT INTO users (email) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [STAFF_EMAIL])).rows[0]?.id
      ?? (await db.query(`SELECT id FROM users WHERE lower(email) = $1`, [STAFF_EMAIL])).rows[0].id;
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [staff]);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await app.close();
    await db.end();
  });

  let driverId = '';
  let tripId = '';

  it('1. a new driver signs up and sends their Ottawa taxi documents', async () => {
    token.driver = await signIn({ phone: PHONES.driver }, 'driver');
    h.driver = { authorization: `Bearer ${token.driver}` };
    expect((await app.inject({ method: 'PATCH', url: '/v1/me', payload: { full_name: 'Sam Smoke' }, headers: h.driver })).statusCode).toBe(200);
    const created = await post('/v1/drivers', { driver_class: 'taxi_and_delivery', vehicle_type: 'car' }, h.driver);
    expect(created.statusCode).toBe(201);
    driverId = created.json().id;
    expect(created.json()).toMatchObject({ status: 'pending_review', active_mode: 'offline' });

    const schema = (await get(`/v1/onboarding/schema?lat=${PARLIAMENT.lat}&lng=${PARLIAMENT.lng}&class=taxi_and_delivery`, h.driver)).json();
    expect(schema.jurisdiction_code).toBe('CA-ON-OTTAWA');

    const today = new Date().toISOString().slice(0, 10);
    const values: Record<string, unknown> = { hst_number: '123456789RT0001' };
    for (const field_key of OTTAWA_DOCS) {
      const up = (await post('/v1/drivers/me/documents/upload-url', { field_key, content_type: 'image/jpeg' }, h.driver)).json();
      expect((await app.inject({ method: 'PUT', url: up.url, headers: up.headers, payload: JPEG })).statusCode).toBe(200);
      values[field_key] = { storage_key: up.storage_key, issued_at: today };
    }
    const sub = await post('/v1/onboarding/submissions', { ...PARLIAMENT, class: 'taxi_and_delivery', values }, h.driver);
    expect(sub.json().errors).toEqual([]);
    expect(sub.json().documents).toHaveLength(OTTAWA_DOCS.length);

    // Not approved yet: cannot go online.
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).statusCode).toBe(403);
  });

  it('2. staff review every document and approve the driver', async () => {
    h.staff = { authorization: `Bearer ${await signIn({ email: STAFF_EMAIL }, 'admin')}` };
    // Approving before the documents are read is refused.
    expect((await post(`/v1/admin/drivers/${driverId}/status`, { status: 'approved' }, h.staff)).statusCode).toBe(409);
    const queue = (await get('/v1/admin/permits', h.staff)).json().filter((p: any) => p.driver_id === driverId);
    expect(queue).toHaveLength(OTTAWA_DOCS.length);
    const nextYear = `${new Date().getFullYear() + 1}-12-31`;
    for (const p of queue) {
      const view = (await get(`/v1/admin/permits/${p.id}/document`, h.staff)).json();
      expect((await app.inject({ url: view.url })).statusCode).toBe(200);
      expect((await post(`/v1/admin/permits/${p.id}/verify`, { decision: 'verified', expires_at: nextYear }, h.staff)).statusCode).toBe(200);
    }
    const approved = await post(`/v1/admin/drivers/${driverId}/status`, { status: 'approved' }, h.staff);
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ status: 'approved', taxi_approved: true });
  });

  it('3. the driver sets up tax numbers and payouts, and goes online', async () => {
    expect((await put('/v1/drivers/me/tax-numbers', { gst_hst_number: '123456789RT0001' }, h.driver)).statusCode).toBe(200);
    const link = await post('/v1/drivers/me/payouts/onboarding', {}, h.driver);
    expect(link.statusCode).toBe(200);
    const acct = (await db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0].stripe_account_id;
    const account = gateway.completeOnboarding(acct); // the driver finishes Stripe's hosted form
    const hook = await app.inject({ method: 'POST', url: '/v1/payments/webhook', payload: JSON.stringify({ id: `evt_smoke_${Date.now()}`, type: 'account.updated', account }), headers: { 'content-type': 'application/json', 'stripe-signature': 'fake' } });
    expect(hook.statusCode).toBe(200);
    expect((await get('/v1/drivers/me/payouts', h.driver)).json()).toMatchObject({ ready: true });

    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).statusCode).toBe(200);
  });

  it('4. a new rider adds a card, gets an estimate and books; the driver accepts', async () => {
    token.rider = await signIn({ phone: PHONES.rider }, 'rider');
    h.rider = { authorization: `Bearer ${token.rider}` };
    expect((await post('/v1/payments/methods/test-card', { payment_method: 'pm_card_visa' }, h.rider)).statusCode).toBe(201);

    const driver = live(token.driver);
    await driver.next((m) => m.type === 'hello');
    driver.send({ type: 'location', ...RIDEAU_CENTRE });
    const rider = live(token.rider);
    await rider.next((m) => m.type === 'hello');
    await new Promise((r) => setTimeout(r, 100));

    const quote = await post('/v1/quotes', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE }, h.rider);
    expect(quote.statusCode).toBe(200);
    expect(quote.json().pricing).toMatchObject({ basis: 'meter' });

    const booked = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, pickup_address: 'Parliament Hill' }, h.rider);
    expect(booked.statusCode).toBe(201);
    tripId = booked.json().id;
    expect(booked.json().payment).toMatchObject({ status: 'authorized', amount_cents: quote.json().pricing.hold_cents });

    const offer = await driver.next((m) => m.type === 'offer');
    expect(offer.trip).toMatchObject({ id: tripId, pickup_address: 'Parliament Hill' });
    driver.send({ type: 'offer_response', trip_id: tripId, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');

    // The rider sees the car move.
    driver.send({ type: 'location', lat: 45.4246, lng: -75.6970 });
    expect(await rider.next((m) => m.type === 'driver_location')).toMatchObject({ trip_id: tripId });
  });

  it('5. the driver picks up, drives with the meter on, and drops off: the rider pays the checked meter', async () => {
    for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${tripId}/status`, { status }, h.driver)).statusCode).toBe(200);
    const rates = (await get(`/v1/trips/${tripId}/meter`, h.driver)).json();
    expect(rates.tariff).toMatchObject({ service_type: 'taxi' });

    // The ride took three minutes (tests run in milliseconds), the last ~110 s of it at ~50 km/h.
    await db.query(`UPDATE trips SET started_at = now() - interval '3 minutes' WHERE id = $1`, [tripId]);
    const now = Date.now();
    const fixes = Array.from({ length: 12 }, (_, i) => ({ lat: 45.4236 - i * 0.00135, lng: -75.7009 + i * 0.0005, accuracy_m: 8, timestamp: now - 110_000 + i * 10_000 }));
    expect((await post('/v1/drivers/me/location', { locations: fixes }, h.driver)).statusCode).toBe(200);
    await app.live.settleTrail();

    const done = await post(`/v1/trips/${tripId}/status`, { status: 'completed', meter: { distance_m: 1_650, wait_seconds: 60 } }, h.driver);
    expect(done.statusCode).toBe(200);
    expect(done.json().payment).toMatchObject({ status: 'captured' });
    const charged = done.json().payment.charged_cents;

    const trip = (await db.query(`SELECT meter, charged_cents FROM trips WHERE id = $1`, [tripId])).rows[0];
    expect(trip.meter.source).toBe('device'); // the phone meter matches the server's own trail
    expect(trip.meter.trail.distance_m).toBeGreaterThan(1_500);
    expect(trip.charged_cents).toBe(charged);

    const receipt = (await get(`/v1/trips/${tripId}/receipt`, h.rider)).json();
    expect(receipt).toMatchObject({ total_cents: charged, fare_basis: 'meter', meter: { distance_m: 1_650 }, currency: 'CAD' });
    expect(receipt.supplier).toMatchObject({ name: 'Sam Smoke', gst_hst_number: '123456789RT0001' });
    expect(receipt.lines.reduce((s: number, l: any) => s + l.amount_cents, 0)).toBe(charged);
    expect((await get(`/v1/trips/${tripId}/receipt`, h.driver)).statusCode).toBe(200);

    // The driver's share goes to their payout account right away.
    const transfer = (await db.query(`SELECT status, amount_cents FROM driver_transfers WHERE trip_id = $1`, [tripId])).rows[0];
    expect(transfer.status).toBe('sent');
    expect(transfer.amount_cents).toBeGreaterThan(0);
    expect(transfer.amount_cents).toBeLessThan(charged);
  });

  it('6. support refunds the ride from the portal', async () => {
    const before = (await get(`/v1/admin/trips/${tripId}/payments`, h.staff)).json();
    expect(before.payments[0]).toMatchObject({ status: 'captured' });
    const refund = await post(`/v1/admin/trips/${tripId}/refunds`, { reason: 'requested_by_customer' }, h.staff);
    expect(refund.statusCode).toBe(201);
    const after = (await get(`/v1/admin/trips/${tripId}/payments`, h.staff)).json();
    expect(after.refunds.length).toBeGreaterThan(0);
    // The rider cannot reach staff tools.
    expect((await post(`/v1/admin/trips/${tripId}/refunds`, {}, h.rider)).statusCode).toBe(403);
  });
});
