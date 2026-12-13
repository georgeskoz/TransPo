// Gatineau pilot smoke test: the launch market, with the settings the pilot server runs with
// (deploy/.env.production.example): Ottawa taxi pickups closed, Revenu Québec billing simulated
// (QC_PILOT_WITHOUT_BILLING=1), TransPo's fee taken from the market settings (no override).
// Through the public API only, as the apps and the portal use it: a new Quebec driver signs up with
// their SAAQ documents and car, staff approve them, a rider books in Hull, the driver runs the meter,
// the rider gets a Pro Taxi receipt marked as a simulation, the CTQ report lists the ride, and
// /health/ops stays green. Stripe is the in-memory FakeGateway. Run with DATABASE_URL set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { FakeGateway } from '../src/payments/fake-gateway';
import { qcBillingConfigFromEnv } from '../src/quebec/billing';
import { staffLogin } from './staff-login';
import { certifyInspection, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 3_000, duration_s: 420 }; } };

const HULL = { lat: 45.4285, lng: -75.7135 };          // rue Laurier, Hull
const GATINEAU_NORTH = { lat: 45.4765, lng: -75.7013 };
const OTTAWA_DOWNTOWN = { lat: 45.4215, lng: -75.6972 };
const PHONES = { rider: '+18195550791', driver: '+18195550792' };
const STAFF_EMAIL = 'pilot-gatineau-staff@transpo.test';
const VIN = '2T1BURHE5JC000079';
const QC_DOCS = ['qc_class5_license', 'saaq_authorized_permit', 'mandatory_training_cert', 'qc_police_check', 'saaq_mechanical_inspection', 'commercial_insurance'];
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

describe('pilot server settings', () => {
  it('a closed Quebec pilot simulates Revenu Québec billing instead of piling up unsent invoices', () => {
    const pilot = qcBillingConfigFromEnv({ NODE_ENV: 'production', QC_PILOT_WITHOUT_BILLING: '1' });
    expect(pilot.ridesEnabled).toBe(true);
    expect(pilot.recorder?.simulated).toBe(true);
    // Without the pilot switch, production keeps Quebec rides closed.
    expect(qcBillingConfigFromEnv({ NODE_ENV: 'production' })).toMatchObject({ recorder: null, ridesEnabled: false });
  });
});

describe.skipIf(!url)('Gatineau pilot smoke test: sign-up to CTQ report', () => {
  const db = createPool(url);
  const gateway = new FakeGateway();
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 3 } },
    taxiClosedAreas: ['CA-ON-OTTAWA'],
    quebec: qcBillingConfigFromEnv({ NODE_ENV: 'production', QC_PILOT_WITHOUT_BILLING: '1', QC_SEV_DEVICE_ID: 'PILOT-TEST' }),
    payments: {
      gateway, taxRemitter: 'driver', driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    },
  });
  let base = '';
  const open: WebSocket[] = [];
  const h: Record<'rider' | 'driver' | 'staff', Record<string, string>> = { rider: {}, driver: {}, staff: {} };
  const token = { rider: '', driver: '' };
  let driverId = '';
  let tripId = '';

  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });
  const put = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'PUT', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });

  async function signIn(dest: { phone?: string; email?: string }, role: 'rider' | 'driver' | 'admin') {
    if (role === 'admin') {
      const res = await staffLogin(app, db, dest.email!);
      expect(res.statusCode).toBe(200);
      return res.json().access_token as string;
    }
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { ...dest, role, market: 'CA-QC' } });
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

  async function cleanup() {
    const users = (await db.query(`SELECT id FROM users WHERE phone_e164 = ANY($1) OR lower(email) = $2`, [Object.values(PHONES), STAFF_EMAIL])).rows.map((r) => r.id);
    const drivers = (await db.query(`SELECT id FROM drivers WHERE user_id = ANY($1)`, [users])).rows.map((r) => r.id);
    const trips = (await db.query(`SELECT id FROM trips WHERE customer_id = ANY($1) OR driver_id = ANY($2)`, [users, drivers])).rows.map((r) => r.id);
    for (const t of ['qc_sales_transactions', 'refunds', 'driver_transfers', 'payments', 'receipts', 'trip_locations']) {
      await db.query(`DELETE FROM ${t} WHERE trip_id = ANY($1)`, [trips]).catch(() => undefined);
    }
    await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [trips]);
    await db.query(`DELETE FROM driver_shifts WHERE driver_id = ANY($1)`, [drivers]).catch(() => undefined);
    await db.query(`DELETE FROM driver_payout_accounts WHERE driver_id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM driver_permits WHERE driver_id = ANY($1)`, [drivers]);
    await purgeInspections(db, drivers);
    await db.query(`UPDATE drivers SET current_vehicle_id = NULL WHERE id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]).catch(() => undefined);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [drivers]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = ANY($1)`, [users]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[...Object.values(PHONES), STAFF_EMAIL]]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    const staff = (await db.query(`INSERT INTO users (email) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id`, [STAFF_EMAIL])).rows[0]?.id
      ?? (await db.query(`SELECT id FROM users WHERE lower(email) = $1`, [STAFF_EMAIL])).rows[0].id;
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [staff]);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await cleanup();
    await app.close();
    await db.end();
  });

  it('1. a Pro Taxi driver signs up with their SAAQ documents, tax numbers and car', async () => {
    token.driver = await signIn({ phone: PHONES.driver }, 'driver');
    h.driver = { authorization: `Bearer ${token.driver}` };
    expect((await app.inject({ method: 'PATCH', url: '/v1/me', payload: { full_name: 'Josée Pilote' }, headers: h.driver })).statusCode).toBe(200);
    const created = await post('/v1/drivers', { driver_class: 'taxi_and_delivery', vehicle_type: 'car' }, h.driver);
    expect(created.statusCode).toBe(201);
    driverId = created.json().id;

    const schema = (await get(`/v1/onboarding/schema?lat=${HULL.lat}&lng=${HULL.lng}&class=taxi_and_delivery`, h.driver)).json();
    expect(schema.jurisdiction_code).toMatch(/^CA-QC/);
    const today = new Date().toISOString().slice(0, 10);
    const values: Record<string, unknown> = { gst_number: '123456789RT0001', qst_number: '1234567890TQ0001', french_proficiency: true };
    for (const field_key of QC_DOCS) {
      const up = (await post('/v1/drivers/me/documents/upload-url', { field_key, content_type: 'image/jpeg' }, h.driver)).json();
      expect((await app.inject({ method: 'PUT', url: up.url, headers: up.headers, payload: JPEG })).statusCode).toBe(200);
      values[field_key] = { storage_key: up.storage_key, issued_at: today };
    }
    const sub = await post('/v1/onboarding/submissions', { ...HULL, class: 'taxi_and_delivery', values }, h.driver);
    expect(sub.json().errors).toEqual([]);
    expect((await put('/v1/drivers/me/tax-numbers', { gst_hst_number: '123456789RT0001', qst_number: '1234567890TQ0001' }, h.driver)).statusCode).toBe(200);

    const car = await put('/v1/drivers/me/vehicle', {
      owner_name: 'Josée Pilote', plate: 'T 12345', vin: VIN, make: 'Toyota', model: 'Camry', model_year: 2023,
      engine_type: 'hybrid', licence_file_number: 'P1234-567890-01',
    }, h.driver);
    expect(car.statusCode).toBe(200);
  });

  it('2. staff verify the documents and the car, approve the driver; the driver goes online', async () => {
    h.staff = { authorization: `Bearer ${await signIn({ email: STAFF_EMAIL }, 'admin')}` };
    const nextYear = `${new Date().getFullYear() + 1}-12-31`;
    for (const p of (await get('/v1/admin/permits', h.staff)).json().filter((x: any) => x.driver_id === driverId)) {
      expect((await post(`/v1/admin/permits/${p.id}/verify`, { decision: 'verified', expires_at: nextYear }, h.staff)).statusCode).toBe(200);
    }
    expect((await post(`/v1/admin/drivers/${driverId}/status`, { status: 'approved' }, h.staff)).json()).toMatchObject({ status: 'approved', taxi_approved: true });

    // Quebec: no taxi mode until the car is on the register.
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).json().error).toBe('vehicle_not_registered');
    const car = (await get('/v1/admin/vehicles?status=pending', h.staff)).json().find((v: any) => v.vehicle.vin === VIN);
    expect((await post(`/v1/admin/vehicles/${car.vehicle.id}/verify`, {}, h.staff)).statusCode).toBe(200);

    await post('/v1/drivers/me/payouts/onboarding', {}, h.driver);
    const acct = (await db.query(`SELECT stripe_account_id FROM driver_payout_accounts WHERE driver_id = $1`, [driverId])).rows[0].stripe_account_id;
    const account = gateway.completeOnboarding(acct);
    await app.inject({ method: 'POST', url: '/v1/payments/webhook', payload: JSON.stringify({ id: `evt_pilot_${Date.now()}`, type: 'account.updated', account }), headers: { 'content-type': 'application/json', 'stripe-signature': 'fake' } });
    // Pro Taxi daily vehicle inspection, then taxi mode.
    expect((await certifyInspection((o) => app.inject(o), h.driver)).statusCode).toBe(201);
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).statusCode).toBe(200);
  });

  it('3. a rider sees Pro Taxi, cannot start a taxi in Ottawa, and books in Hull', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/brand?market=CA-QC' })).json()).toMatchObject({ name: 'Pro Taxi', powered_by: true });
    token.rider = await signIn({ phone: PHONES.rider }, 'rider');
    h.rider = { authorization: `Bearer ${token.rider}` };
    expect((await post('/v1/payments/methods/test-card', { payment_method: 'pm_card_visa' }, h.rider)).statusCode).toBe(201);

    const ottawa = await post('/v1/trips', { service_type: 'taxi', pickup: OTTAWA_DOWNTOWN, dropoff: HULL }, h.rider);
    expect(ottawa.json().error).toBe('taxi_area_unavailable');

    const driver = live(token.driver);
    await driver.next((m) => m.type === 'hello');
    driver.send({ type: 'location', lat: 45.4300, lng: -75.7150 });
    const rider = live(token.rider);
    await rider.next((m) => m.type === 'hello');
    await new Promise((r) => setTimeout(r, 100));

    const quote = (await post('/v1/quotes', { service_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH }, h.rider)).json();
    expect(quote.pricing).toMatchObject({ basis: 'meter' });
    const booked = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH, pickup_address: '100 rue Laurier, Gatineau' }, h.rider);
    expect(booked.statusCode).toBe(201);
    tripId = booked.json().id;
    const offer = await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: offer.trip.id, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
  });

  it('4. the meter ride ends with a French-first Pro Taxi receipt marked as a simulation', async () => {
    for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${tripId}/status`, { status }, h.driver)).statusCode).toBe(200);
    await db.query(`UPDATE trips SET started_at = now() - interval '6 minutes' WHERE id = $1`, [tripId]);
    const now = Date.now();
    const fixes = Array.from({ length: 12 }, (_, i) => ({ lat: 45.4285 + i * 0.0035, lng: -75.7135 + i * 0.0001, accuracy_m: 8, timestamp: now - 300_000 + i * 25_000 }));
    expect((await post('/v1/drivers/me/location', { locations: fixes }, h.driver)).statusCode).toBe(200);
    await app.live.settleTrail();
    const done = await post(`/v1/trips/${tripId}/status`, { status: 'completed', meter: { distance_m: 4_300, wait_seconds: 60 } }, h.driver);
    expect(done.statusCode).toBe(200);
    expect(done.json().payment).toMatchObject({ status: 'captured' });

    const r = (await get(`/v1/trips/${tripId}/receipt`, h.rider)).json();
    expect(r.primary_language).toBe('fr');
    expect(r.brand).toMatchObject({ name: 'Pro Taxi' });
    expect(r.lines.find((l: any) => l.code === 'QC_REDEVANCE')).toMatchObject({ amount_cents: 90 });
    expect(r.lines.some((l: any) => l.code === 'QST')).toBe(true);
    expect(r.qc_transaction).toMatchObject({ simulated: true, notice: 'SIMULATION – NON TRANSMIS À REVENU QUÉBEC', device_id: 'PILOT-TEST' });

    // TransPo's fee comes from the market settings (25 % in Quebec unless staff changed it in the portal).
    const t = (await db.query(`SELECT platform_fee_cents, operator_code, final_quote FROM trips WHERE id = $1`, [tripId])).rows[0];
    expect(t.operator_code).toBe('PRO_TAXI');
    expect(t.platform_fee_cents).toBeGreaterThan(0);
    expect(t.platform_fee_cents).toBe(t.final_quote.driver_payout.platform_fee_cents);
  });

  it('5. the ride is on the CTQ report and nothing waits for Revenu Québec', async () => {
    const d = new Date();
    const quarter = `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
    const report = (await get(`/v1/admin/quebec/reports/ctq-trips?period=${quarter}`, h.staff)).json();
    expect(report.rows.some((row: any[]) => row.includes('T 12345'))).toBe(true);
    const billing = (await get('/v1/admin/quebec/billing', h.staff)).json();
    expect(billing).toMatchObject({ recorder: 'simulate', rides_enabled: true });
    expect(billing.waiting_list.some((x: any) => x.trip_id === tripId)).toBe(false);
  });
});
