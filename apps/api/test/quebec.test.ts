// Quebec: vehicle register, Revenu Québec billing transactions, bilingual receipts, the agent tax
// model and the CTQ / Revenu Québec reports, end to end against PostgreSQL + PostGIS with the
// fake payment gateway. Run with DATABASE_URL set; the config tests run without it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { DEFAULT_TAXI_LICENSING } from '@transpo/dispatch';
import { buildApp, createPool, quebecReportOptions, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { FakeGateway } from '../src/payments/fake-gateway';
import { CommunicationError, qcBillingConfigFromEnv, type QcBillingConfig, type SalesRecorder, type SevTransaction } from '../src/quebec/billing';
import { parsePeriod, toCsv } from '../src/quebec/reports';
import { staffLogin } from './staff-login';
import { certifyInspection, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 6_000, duration_s: 720 }; } };

const HULL = { lat: 45.4285, lng: -75.7135 };
const GATINEAU_NORTH = { lat: 45.4765, lng: -75.7013 };

const RIDER = '10000000-0000-0000-0000-0000000000f1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000000f2';
const STAFF = '10000000-0000-0000-0000-0000000000f3';
const DRIVER = '20000000-0000-0000-0000-0000000000f1';
const PHONES = { rider: '+18195550721', driver: '+18195550722' };
const STAFF_EMAIL = 'quebec-staff@transpo.test';
const VIN = '2T1BURHE5JC000001';

describe('Quebec billing settings', () => {
  it('production refuses Quebec rides until billing is certified, unless a closed pilot says otherwise', () => {
    expect(qcBillingConfigFromEnv({ NODE_ENV: 'production' }).ridesEnabled).toBe(false);
    expect(qcBillingConfigFromEnv({ NODE_ENV: 'production', QC_BILLING_PROVIDER: 'simulate' }).ridesEnabled).toBe(false);
    expect(qcBillingConfigFromEnv({ NODE_ENV: 'production', QC_PILOT_WITHOUT_BILLING: '1' }).ridesEnabled).toBe(true);
    expect(qcBillingConfigFromEnv({}).recorder?.name).toBe('simulate');
    expect(qcBillingConfigFromEnv({}).ridesEnabled).toBe(true);
    expect(() => qcBillingConfigFromEnv({ QC_BILLING_PROVIDER: 'mevweb' })).toThrow(/certified/);
    expect(() => qcBillingConfigFromEnv({ QC_BILLING_PROVIDER: 'nope' })).toThrow(/Unknown/);
  });

  it('reads the CTQ identifier and Quick Method rates', () => {
    expect(quebecReportOptions({})).toEqual({ operatorId: null, quickMethod: { gst: 0.036, qst: 0.066 } });
    expect(quebecReportOptions({ CTQ_OPERATOR_ID: 'R-123', QC_QUICK_METHOD_GST: '0.04' }).quickMethod.gst).toBe(0.04);
    expect(() => quebecReportOptions({ QC_QUICK_METHOD_QST: '9' })).toThrow();
  });

  it('parses report periods and writes CSV Excel can open', () => {
    expect(parsePeriod('2026-Q4')).toEqual({ from: '2026-10-01', to: '2027-01-01', label: '2026-Q4' });
    expect(parsePeriod('2026-02')).toEqual({ from: '2026-02-01', to: '2026-03-01', label: '2026-02' });
    expect(() => parsePeriod('2026-13')).toThrow();
    const csv = toCsv({ title: 't', columns: ['a', 'b'], rows: [['x, y', 'dit "oui"']], warnings: [] });
    expect(csv).toBe('﻿a,b\r\n"x, y","dit ""oui"""\r\n');
  });
});

/** Stands in for MEV-WEB: answers like Revenu Québec, or fails as if unreachable. */
class FakeMevWeb implements SalesRecorder {
  readonly name = 'fake-mevweb';
  readonly certified = true;
  readonly simulated = false;
  down = false;
  sent: SevTransaction[] = [];
  async send(tx: SevTransaction) {
    if (this.down) throw new CommunicationError('MEV-WEB unreachable');
    this.sent.push(tx);
    return { rq_transaction_id: `RQ-${tx.sev_number}`, processed_at: new Date(), qr_url: `https://mev-web.example/f/${tx.sev_number}` };
  }
}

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

describe.skipIf(!url)('Quebec compliance (PostGIS + fake Stripe + fake MEV-WEB)', () => {
  const db = createPool(url);
  const mev = new FakeMevWeb();
  const quebec: QcBillingConfig = { recorder: mev, deviceId: 'TEST-SRV', ridesEnabled: true };
  const taxiClosedAreas: string[] = [];
  const licensing = { ...DEFAULT_TAXI_LICENSING, allow_return_pickup: { 'CA-ON-OTTAWA': false, 'CA-QC': false } };
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 }, licensing },
    platformFeeRate: 0.2,
    payments: {
      gateway: new FakeGateway(), taxRemitter: 'driver', quebecTaxRemitter: 'agent',
      driverReturnUrl: 'transpodriver://payouts', driverRefreshUrl: 'transpodriver://payouts',
      platform: { name: 'TransPo Inc.', gst_hst_number: '111111111RT0001', qst_number: '1111111111TQ0001' },
    },
    quebec,
    taxiClosedAreas,
  });
  let base = '';
  const open: WebSocket[] = [];
  const h: Record<'rider' | 'driver' | 'staff', Record<string, string>> = { rider: {}, driver: {}, staff: {} };
  const quarter = (() => { const d = new Date(); return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`; })();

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
  const put = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'PUT', url: path, payload, headers });
  const get = (path: string, headers: Record<string, string>) => app.inject({ method: 'GET', url: path, headers });

  async function driverOnline() {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${h.driver.authorization!.slice(7)}`]);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    c.send({ type: 'location', ...HULL });
    await new Promise((r) => setTimeout(r, 50));
    return c;
  }

  /** Books a Gatineau ride, drives it and drops off with a meter reading. */
  async function gatineauRide() {
    const driver = await driverOnline();
    const res = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH, tip_rate: 0.1, pickup_address: '100 rue Laurier, Gatineau' }, h.rider);
    expect(res.statusCode).toBe(201);
    const trip = res.json();
    const offer = await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: offer.trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${trip.id}/status`, { status }, h.driver)).statusCode).toBe(200);
    const done = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', meter: { distance_m: 4_000, wait_seconds: 0 } }, h.driver);
    expect(done.json().payment.status).toBe('captured');
    return trip;
  }

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id = '${RIDER}'`;
    await db.query(`DELETE FROM qc_sales_transactions WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM refunds WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM driver_transfers WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM payments WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM receipts WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = $1`, [RIDER]);
    await purgeInspections(db, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [[PHONES.rider, PHONES.driver, STAFF_EMAIL]]);
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = ANY($1) AND NOT id = ANY($2)`, [[PHONES.rider, PHONES.driver], [RIDER, DRIVER_USER]]);
    await db.query(`UPDATE users SET email = NULL WHERE lower(email) = $1 AND id <> $2`, [STAFF_EMAIL, STAFF]);
    await db.query(`INSERT INTO users (id, phone_e164, email) VALUES ($1, $4, NULL), ($2, $5, NULL), ($3, NULL, $6)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`,
      [RIDER, DRIVER_USER, STAFF, PHONES.rider, PHONES.driver, STAFF_EMAIL]);
    await db.query(`UPDATE users SET full_name = 'Camille Chauffeure' WHERE id = $1`, [DRIVER_USER]);
    await db.query(`INSERT INTO staff_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [STAFF]);
    await db.query(
      `INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode, gst_hst_number, qst_number)
       VALUES ($1, $2, 'taxi_and_delivery', true, 'pending_review', 'offline', '123456789RT0001', '1234567890TQ0001')`, [DRIVER, DRIVER_USER]);
    const schema = bundledSchema(['CA-QC'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0];
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j.id, key]);
    }
    h.rider = await signIn({ phone: PHONES.rider }, 'rider');
    h.driver = await signIn({ phone: PHONES.driver }, 'driver');
    h.staff = await signIn({ email: STAFF_EMAIL }, 'admin');
    await post('/v1/payments/methods/test-card', {}, h.rider);
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await app.live.hub.store.remove(DRIVER);
    mev.down = false;
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await cleanup();
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [[RIDER, DRIVER_USER, STAFF]]);
    await app.close();
    await db.end();
  });

  it('puts the driver and their car on the register before Quebec rides', async () => {
    // Approval adds the driver to the CTQ register.
    expect((await post(`/v1/admin/drivers/${DRIVER}/status`, { status: 'approved' }, h.staff)).statusCode).toBe(200);
    expect((await db.query(`SELECT registered_at IS NOT NULL AS r FROM drivers WHERE id = $1`, [DRIVER])).rows[0].r).toBe(true);

    // No verified car yet: no taxi mode.
    const blocked = await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('vehicle_not_registered');

    expect((await put('/v1/drivers/me/vehicle', { vin: 'BAD' }, h.driver)).statusCode).toBe(400);
    const car = await put('/v1/drivers/me/vehicle', {
      owner_name: 'Camille Chauffeure', owner_identifier: 'SAAQ-55555', plate: 'ABC 123', vin: VIN.toLowerCase(), make: 'Toyota', model: 'Prius',
      model_year: 2022, odometer_km: 40_000, engine_type: 'hybrid', licence_file_number: 'C1234-567890-01',
    }, h.driver);
    expect(car.statusCode).toBe(200);
    expect(car.json()).toMatchObject({ vehicle: { vin: VIN, status: 'pending', low_emission: false }, licence_file_number: 'C1234-567890-01' });
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).statusCode).toBe(403);

    const pending = (await get('/v1/admin/vehicles?status=pending', h.staff)).json();
    const mine = pending.find((v: any) => v.vehicle.vin === VIN);
    expect(mine).toMatchObject({ driver_name: 'Camille Chauffeure' });
    expect((await post(`/v1/admin/vehicles/${mine.vehicle.id}/verify`, {}, h.driver)).statusCode).toBe(403);
    expect((await post(`/v1/admin/vehicles/${mine.vehicle.id}/verify`, {}, h.staff)).json().vehicle.status).toBe('registered');

    // Pro Taxi: the daily vehicle inspection comes before taxi mode.
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).json().error).toBe('inspection_required');
    expect((await certifyInspection((o) => app.inject(o), h.driver)).statusCode).toBe(201);
    expect((await post('/v1/drivers/me/mode', { mode: 'taxi' }, h.driver)).statusCode).toBe(200);
    // Going online opened a shift (the SEV user's log-in).
    expect((await db.query(`SELECT count(*)::int AS n FROM driver_shifts WHERE driver_id = $1 AND ended_at IS NULL`, [DRIVER])).rows[0].n).toBe(1);
  });

  it('bills a Gatineau ride: French-first receipt, Revenu Québec transaction, tax remitted for the driver', async () => {
    const trip = await gatineauRide();
    const r = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(r.primary_language).toBe('fr');
    expect(r.lines.find((l: any) => l.code === 'FARE')).toMatchObject({ label_fr: 'Course', label_en: 'Fare' });
    expect(r.lines.find((l: any) => l.code === 'QST')).toMatchObject({ label_fr: 'TVQ 9,975%', label_en: 'QST 9.975%' });
    expect(r.lines.find((l: any) => l.code === 'QC_REDEVANCE')).toMatchObject({ amount_cents: 90, label_en: 'Remunerated passenger transportation dues' });
    // The driver is the supplier; the platform remits their GST/QST as agent.
    expect(r.supplier).toEqual({ name: 'Camille Chauffeure', gst_hst_number: '123456789RT0001', qst_number: '1234567890TQ0001' });
    expect(r.tax_remitter).toBe('agent');
    // Quebec riders book with Pro Taxi, powered by TransPo, which takes the payment.
    expect(r.brand).toMatchObject({ name: 'Pro Taxi', powered_by_fr: 'Propulsé par TransPo', powered_by_en: 'Powered by TransPo' });
    expect(r.operator).toMatchObject({ name: 'Pro Taxi' });
    expect(r.platform.name).toBe('TransPo Inc.');
    // TransPo's fee is recorded on the trip, on the meter price actually charged.
    const fee = (await db.query(`SELECT platform_fee_cents, operator_code, final_quote FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(fee.operator_code).toBe('PRO_TAXI');
    expect(fee.platform_fee_cents).toBe(Math.round(fee.final_quote.fare_cents * 0.2));
    expect(fee.platform_fee_cents).toBe(fee.final_quote.driver_payout.platform_fee_cents);
    expect(r.qc_invoice).toMatchObject({ pricing_type: 'taximeter', pricing_type_short: 'Tarif taxi.', tax_mention: 'FP' });
    expect(r.qc_transaction).toMatchObject({ status: 'transmitted', simulated: false, device_id: 'TEST-SRV', notice: null, online_link_label: 'Consulter la facture en ligne' });
    expect(r.qc_transaction.rq_transaction_id).toBe(`RQ-${r.qc_transaction.sev_number}`);
    expect(r.qc_transaction.qr_png).toMatch(/^data:image\/png;base64,/);
    expect(mev.sent.at(-1)).toMatchObject({ kind: 'invoice', trip_id: trip.id, subtotal_cents: r.subtotal_cents });

    // The driver's transfer leaves the fare's GST/QST with the platform, which files it for them.
    const tr = (await db.query(`SELECT breakdown FROM driver_transfers WHERE trip_id = $1`, [trip.id])).rows[0].breakdown;
    expect(tr.tax_cents).toBe(0);
    const gst = r.lines.find((l: any) => l.code === 'GST').amount_cents;
    const qst = r.lines.find((l: any) => l.code === 'QST').amount_cents;
    expect(tr.fare_gst_cents).toBe(gst - 5); // 5 ¢ of GST is on the redevance
    expect(tr.fare_qst_cents).toBe(qst - 10); // and 10 ¢ of QST ($1.05 with tax)
    expect(tr.tax_remitted_for_driver_cents).toBe(tr.fare_gst_cents + tr.fare_qst_cents);

    // The trip knows when it started and in which car.
    const t = (await db.query(`SELECT started_at IS NOT NULL AS s, vehicle_id IS NOT NULL AS v FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(t).toEqual({ s: true, v: true });

    // A refund is a credit note with the taxes in proportion.
    const refund = await post(`/v1/admin/trips/${trip.id}/refunds`, { amount_cents: 500, reason: 'Détour', reverse_driver: true }, h.staff);
    expect(refund.statusCode).toBe(201);
    const cn = (await db.query(`SELECT * FROM qc_sales_transactions WHERE trip_id = $1 AND kind = 'credit_note'`, [trip.id])).rows[0];
    expect(cn).toMatchObject({ total_cents: -500, status: 'transmitted' });
    expect(cn.gst_cents).toBeLessThan(0);
    expect(cn.subtotal_cents + cn.gst_cents + cn.qst_cents).toBe(-500);
  });

  it('marks the invoice "PROBLÈME DE COMMUNICATION" when MEV-WEB is down, and sends it later', async () => {
    mev.down = true;
    const trip = await gatineauRide();
    const r = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(r.qc_transaction).toMatchObject({ status: 'pending', notice: 'PROBLÈME DE COMMUNICATION', rq_transaction_id: null, qr_png: null });
    const st = (await get('/v1/admin/quebec/billing', h.staff)).json();
    expect(st.waiting).toBeGreaterThanOrEqual(1);
    expect(st.waiting_list.some((x: any) => x.trip_id === trip.id)).toBe(true);

    mev.down = false;
    expect((await post('/v1/admin/quebec/billing/retry', {}, h.staff)).json().retried).toBeGreaterThanOrEqual(1);
    const again = (await get(`/v1/trips/${trip.id}/receipt`, h.rider)).json();
    expect(again.qc_transaction).toMatchObject({ status: 'transmitted', notice: null });
  });

  it('refuses Quebec bookings while billing is not ready', async () => {
    quebec.ridesEnabled = false;
    try {
      const res = await post('/v1/trips', { service_type: 'taxi', pickup: HULL, dropoff: GATINEAU_NORTH }, h.rider);
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe('quebec_rides_unavailable');
    } finally {
      quebec.ridesEnabled = true;
    }
  });

  it('can switch off taxi pickups in Ottawa while Gatineau and parcels stay open', async () => {
    const OTTAWA_DOWNTOWN = { lat: 45.4215, lng: -75.6972 };
    taxiClosedAreas.push('CA-ON-OTTAWA');
    try {
      const ott = await post('/v1/trips', { service_type: 'taxi', pickup: OTTAWA_DOWNTOWN, dropoff: HULL }, h.rider);
      expect(ott.statusCode).toBe(422);
      expect(ott.json().error).toBe('taxi_area_unavailable');
      // A Gatineau pickup may still drop off in Ottawa.
      const gat = await post('/v1/quotes', { service_type: 'taxi', pickup: HULL, dropoff: OTTAWA_DOWNTOWN }, h.rider);
      expect(gat.statusCode).toBe(200);
      const parcel = await post('/v1/quotes', { service_type: 'parcel', pickup: OTTAWA_DOWNTOWN, dropoff: HULL }, h.rider);
      expect(parcel.json().error).not.toBe('taxi_area_unavailable');
    } finally {
      taxiClosedAreas.length = 0;
    }
  });

  it('with return pickups on in Ottawa, a booked Ottawa trip back to Gatineau opens, Ottawa-only trips stay closed', async () => {
    const OTTAWA_DOWNTOWN = { lat: 45.4215, lng: -75.6972 };
    const LANSDOWNE = { lat: 45.3980, lng: -75.6840 };
    taxiClosedAreas.push('CA-ON-OTTAWA');
    licensing.allow_return_pickup['CA-ON-OTTAWA'] = true;
    try {
      const home = await post('/v1/quotes', { service_type: 'taxi', pickup: OTTAWA_DOWNTOWN, dropoff: HULL }, h.rider);
      expect(home.statusCode).toBe(200);
      const local = await post('/v1/quotes', { service_type: 'taxi', pickup: OTTAWA_DOWNTOWN, dropoff: LANSDOWNE }, h.rider);
      expect(local.json().error).toBe('taxi_area_unavailable');
    } finally {
      taxiClosedAreas.length = 0;
      licensing.allow_return_pickup['CA-ON-OTTAWA'] = false;
    }
  });

  it('exports the CTQ trip report, the registers and the Revenu Québec statements', async () => {
    const report = (await get(`/v1/admin/quebec/reports/ctq-trips?period=${quarter}`, h.staff)).json();
    const mine = report.rows.filter((row: any[]) => row[11] === 'ABC 123');
    expect(mine.length).toBe(2);
    const col = (name: string) => report.columns.indexOf(name);
    expect(mine[0][col('numero_dossier_permis_chauffeur')]).toBe('C1234-567890-01');
    expect(mine[0][col('nid')]).toBe(VIN);
    expect(mine[0][col('mode_transport')]).toBe('exclusif');
    expect(mine[0][col('faibles_emissions_ou_motorisation')]).toBe('hybride');
    expect(mine[0][col('point_depart')]).toContain('100 rue Laurier, Gatineau');
    expect(Number(mine[0][col('montant_facture_client')])).toBeGreaterThan(0);
    expect(report.warnings).toContain("CTQ_OPERATOR_ID n'est pas défini : l'identifiant attribué par la CTQ est vide.");

    const csv = await get(`/v1/admin/quebec/reports/ctq-trips?period=${quarter}&format=csv`, h.staff);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\r\n')[0]).toContain('date_heure_demande');
    expect((await get('/v1/admin/quebec/reports/ctq-trips', h.staff)).statusCode).toBe(400);
    expect((await get('/v1/admin/quebec/reports/ctq-trips?period=soon', h.staff)).statusCode).toBe(400);
    expect((await get(`/v1/admin/quebec/reports/ctq-trips?period=${quarter}`, h.rider)).statusCode).toBe(403);

    const reg = (await get(`/v1/admin/quebec/reports/trip-register?period=${quarter}`, h.staff)).json();
    expect(reg.rows.length).toBeGreaterThanOrEqual(2);

    const cars = (await get('/v1/admin/quebec/reports/vehicles', h.staff)).json();
    expect(cars.rows.find((r: any[]) => r[4] === VIN)).toBeTruthy();
    const drivers = (await get('/v1/admin/quebec/reports/drivers', h.staff)).json();
    expect(drivers.rows.find((r: any[]) => r[0] === 'Camille Chauffeure')).toMatchObject({ 2: 'C1234-567890-01', 3: 'oui' });

    const tax = (await get(`/v1/admin/quebec/reports/driver-tax?period=${quarter}`, h.staff)).json();
    const row = tax.rows.find((r: any[]) => r[0] === 'Camille Chauffeure');
    expect(row[3]).toBe(2);
    const sales = Number(row[4]);
    expect(Number(row[7])).toBeCloseTo(sales * 0.036, 1);
    expect(Number(row[8])).toBeCloseTo(sales * 0.066, 1);
    expect(Number(row[9])).toBeCloseTo(Number(row[5]) + Number(row[6]), 2);

    const dues = (await get(`/v1/admin/quebec/reports/redevance?period=${quarter}`, h.staff)).json();
    expect(dues.rows[0][0]).toBeGreaterThanOrEqual(2);

    // TransPo's platform fee on these rides, for admin reporting.
    const mineIds = (await db.query(`SELECT id, platform_fee_cents FROM trips WHERE customer_id = $1 AND charged_cents IS NOT NULL`, [RIDER])).rows;
    const fees = (await get(`/v1/admin/reports/platform-fees?period=${quarter}`, h.staff)).json();
    const rows = fees.detail.rows.filter((r: any[]) => mineIds.some((t) => t.id === r[0]));
    expect(rows.length).toBe(mineIds.length);
    expect(rows.every((r: any[]) => r[2] === 'CA-QC' && r[3] === 'Pro Taxi' && r[4] === 'taxi')).toBe(true);
    const feeSum = rows.reduce((s: number, r: any[]) => s + Math.round(Number(r[7]) * 100), 0);
    expect(feeSum).toBe(mineIds.reduce((s, t) => s + t.platform_fee_cents, 0));
    // The refunded ride gives back the same share of its fee.
    expect(rows.some((r: any[]) => Number(r[6]) > 0 && Number(r[8]) < Number(r[7]))).toBe(true);
    const qc = fees.summary.find((g: any) => g.market === 'CA-QC' && g.operator_code === 'PRO_TAXI' && g.service_type === 'taxi');
    expect(qc.fee_cents).toBeGreaterThanOrEqual(feeSum);
    expect((await get(`/v1/admin/reports/platform-fees?period=${quarter}`, h.rider)).statusCode).toBe(403);
    expect((await get(`/v1/admin/reports/platform-fees?period=${quarter}&format=csv`, h.staff)).body.split('\r\n')[0]).toContain('platform_fee');
  });

  it('closes the shift when the driver goes offline', async () => {
    expect((await post('/v1/drivers/me/mode', { mode: 'offline' }, h.driver)).statusCode).toBe(200);
    expect((await db.query(`SELECT count(*)::int AS n FROM driver_shifts WHERE driver_id = $1 AND ended_at IS NULL`, [DRIVER])).rows[0].n).toBe(0);
  });
});
