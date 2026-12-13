// A Gatineau taxi ride that starts at 22:50 and ends at 23:10: the meter keeps the day base fare
// and charges the stretch after 23:00 at the CTQ night rate. Needs DATABASE_URL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { quote, presets } from '@transpo/pricing';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { FakeGateway } from '../src/payments/fake-gateway';
import { insertCertification, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 4_000, duration_s: 600 }; } };
const MUSEUM_OF_HISTORY = { lat: 45.43, lng: -75.7092 }; // Gatineau
const VIN = '2T1BURHE5JC000M01';
const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 }; // Gatineau
const RIDER = '10000000-0000-0000-0000-0000000004a1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000004a2';
const DRIVER = '20000000-0000-0000-0000-0000000004a2';
const PHONES = { rider: '+18195550771', driver: '+18195550772' };

const T2250 = Date.parse('2026-12-08T03:50:00Z'); // 2026-12-07 22:50 in Gatineau (EST), in the past

describe.skipIf(!url)('taxi meter across the 23:00 night rate (PostGIS + fake Stripe)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute, push: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 } },
    payments: { gateway: new FakeGateway(), taxRemitter: 'driver', driverReturnUrl: 'x://p', driverRefreshUrl: 'x://p', platform: { name: 'TransPo Inc.', gst_hst_number: null, qst_number: null } },
  });
  let base = '';
  const h: Record<'rider' | 'driver', Record<string, string>> = { rider: {}, driver: {} };
  const open: WebSocket[] = [];
  const post = (path: string, payload: object, headers: Record<string, string>) => app.inject({ method: 'POST', url: path, payload, headers });

  async function signIn(phone: string, role: 'rider' | 'driver') {
    const { challenge_id, dev_code } = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } })).json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    return { authorization: `Bearer ${res.json().access_token}` };
  }
  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id = '${RIDER}'`;
    for (const t of ['refunds', 'driver_transfers', 'payments', 'receipts', 'trip_locations', 'qc_sales_transactions']) await db.query(`DELETE FROM ${t} WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM payment_customers WHERE user_id = $1`, [RIDER]);
    await purgeInspections(db, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [Object.values(PHONES)]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    await db.query(`UPDATE users SET phone_e164 = NULL WHERE phone_e164 = ANY($1) AND NOT id = ANY($2)`, [Object.values(PHONES), [RIDER, DRIVER_USER]]);
    await db.query(`INSERT INTO users (id, phone_e164) VALUES ($1, $3), ($2, $4) ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164`,
      [RIDER, DRIVER_USER, PHONES.rider, PHONES.driver]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'taxi')`, [DRIVER, DRIVER_USER]);
    // A car on file with today's Pro Taxi vehicle inspection (needed for taxi offers in Quebec).
    const car = (await db.query(`INSERT INTO vehicles (owner_name, plate, vin, make, model, model_year, engine_type, registered_at)
      VALUES ('Test', 'MTR 001', $1, 'Toyota', 'Camry', 2022, 'hybrid', now()) RETURNING id`, [VIN])).rows[0].id;
    await db.query(`UPDATE drivers SET current_vehicle_id = $2 WHERE id = $1`, [DRIVER, car]);
    await insertCertification(db, DRIVER);
    const schema = bundledSchema(['CA-QC'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0];
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j.id, key]);
    }
    h.rider = await signIn(PHONES.rider, 'rider');
    h.driver = await signIn(PHONES.driver, 'driver');
    await post('/v1/payments/methods/test-card', {}, h.rider);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await cleanup();
    await app.close();
    await db.end();
  });

  it('gives the driver app every period of the tariff, and charges day then night rates', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${h.driver.authorization!.slice(7)}`]);
    open.push(ws);
    const msgs: any[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on('open', r));
    await new Promise((r) => setTimeout(r, 200));
    ws.send(JSON.stringify({ type: 'location', ...MUSEUM_OF_HISTORY }));
    await new Promise((r) => setTimeout(r, 100));

    const booked = await post('/v1/trips', { service_type: 'taxi', operator_type: 'taxi', pickup: MUSEUM_OF_HISTORY, dropoff: LAC_LEAMY }, h.rider);
    expect(booked.statusCode).toBe(201);
    const tripId = booked.json().id;
    for (let i = 0; i < 40 && !msgs.some((m) => m.type === 'offer'); i++) await new Promise((r) => setTimeout(r, 50));
    ws.send(JSON.stringify({ type: 'offer_response', trip_id: tripId, accept: true }));
    await app.live.dispatcher.settle();
    for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${tripId}/status`, { status }, h.driver)).statusCode).toBe(200);

    // The rider watches the driver's running meter (at most every 5 s).
    const rider = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${h.rider.authorization!.slice(7)}`]);
    open.push(rider);
    const seen: any[] = [];
    rider.on('message', (d) => seen.push(JSON.parse(d.toString())));
    await new Promise((r) => rider.on('open', r));
    await new Promise((r) => setTimeout(r, 200));
    ws.send(JSON.stringify({ type: 'meter', trip_id: tripId, distance_m: 1234.5, wait_seconds: 30, fare_cents: 695 }));
    ws.send(JSON.stringify({ type: 'meter', trip_id: tripId, distance_m: 1300, wait_seconds: 30, fare_cents: 710 }));
    ws.send(JSON.stringify({ type: 'meter', trip_id: '30000000-0000-4000-8000-000000000000', distance_m: 1, wait_seconds: 0, fare_cents: 1 }));
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.filter((m) => m.type === 'meter')).toEqual([expect.objectContaining({ trip_id: tripId, distance_m: 1235, fare_cents: 695 })]);

    const rates = (await app.inject({ url: `/v1/trips/${tripId}/meter`, headers: h.driver })).json();
    expect(rates.time_zone).toBe('America/Toronto');
    expect(rates.tariffs.map((t: any) => t.period).sort()).toEqual(['day', 'night']);
    const day = rates.tariffs.find((t: any) => t.period === 'day');
    const night = rates.tariffs.find((t: any) => t.period === 'night');

    // The ride ran 22:50 -> 23:10 at a steady speed: half the distance before 23:00, half after.
    await db.query(`UPDATE trips SET started_at = to_timestamp($2 / 1000.0) WHERE id = $1`, [tripId, T2250]);
    await db.query(
      `INSERT INTO trip_locations (trip_id, driver_id, point, recorded_at)
       SELECT $1, $2, ST_SetSRID(ST_MakePoint(-75.72, 45.43 + i * 0.001), 4326)::geography, to_timestamp($3 / 1000.0) + i * interval '10 seconds'
         FROM generate_series(0, 120) AS i`, [tripId, DRIVER, T2250]);
    const done = await post(`/v1/trips/${tripId}/status`, { status: 'completed', meter: { distance_m: 13_300, wait_seconds: 0 } }, h.driver);
    expect(done.statusCode).toBe(200);

    const row = (await db.query(`SELECT final_quote, meter FROM trips WHERE id = $1`, [tripId])).rows[0];
    const km = row.meter.distance_m / 1000;
    const dayOnly = quote({ ...presets.CTQ_DAY, ...day }, presets.QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: row.meter.distance_m, wait_seconds: 0 });
    // Day base fare, ~half the km at each rate.
    const expected = day.base_fare_cents + (km / 2) * day.per_km_cents + (km / 2) * night.per_km_cents;
    expect(Math.abs(row.final_quote.meter_display_cents - expected)).toBeLessThan(day.per_km_cents * 0.2);
    expect(row.final_quote.meter_display_cents).toBeGreaterThan(dayOnly.meter_display_cents);
  });
});
