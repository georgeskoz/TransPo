// Taxi trip chaining end to end (Mr. Kozah 2026-12-14): a Gatineau taxi with a passenger aboard, about to
// drop off near a new pickup, is offered that ride first; it waits behind the current ride until the drop-off.
// Offer time and chaining come from the market's Paramètres. Needs DATABASE_URL. Ids e7-series, phones +1819555097x.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { outOfCity } from '../src/live/dispatcher';
import { insertCertification, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 3_000, duration_s: 420 }; } };

const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 }; // ride A pickup
const HULL_CENTRE = { lat: 45.432, lng: -75.718 }; // ride A drop-off
const MUSEUM_OF_HISTORY = { lat: 45.43, lng: -75.7092 }; // ride B pickup, ~730 m from A's drop-off
const ON_THE_WAY = { lat: 45.437, lng: -75.725 }; // driver with A's passenger aboard, ~750 m from the drop-off
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 }; // Ottawa

const RIDER_A = '10000000-0000-0000-0000-0000000000e7';
const RIDER_B = '10000000-0000-0000-0000-0000000000e8';
const DRIVER = '20000000-0000-0000-0000-0000000000e7';
const DRIVER_USER = '10000000-0000-0000-0000-0000000000e9';
const USERS = [RIDER_A, RIDER_B, DRIVER_USER];
const PHONES = ['+18195550971', '+18195550972', '+18195550973'];
const VIN = '1HGCHANE7X0000071';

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
      const t = setTimeout(() => reject(new Error(`timed out waiting; got ${JSON.stringify(this.msgs.map((x) => x.type))}`)), ms);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); this.msgs.splice(this.msgs.indexOf(m), 1); resolve(m); } });
    });
  }
  send(m: Msg) { this.ws.send(JSON.stringify(m)); }
}

describe.skipIf(!url)('taxi trip chaining (PostGIS + websockets)', () => {
  const db = createPool(url);
  // No offer time in code: the market's Paramètres value is used.
  const app = buildApp({
    db, routes: fixedRoute, push: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0 },
  });
  let base = '';
  const open: WebSocket[] = [];
  const tokens: Record<string, string> = {};

  async function signIn(userId: string, role: 'rider' | 'driver') {
    const phone = PHONES[USERS.indexOf(userId)]!;
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    tokens[userId] = res.json().access_token;
  }
  const bearer = (id: string) => ({ authorization: `Bearer ${tokens[id]}` });
  const post = (path: string, payload: object, who: string) => app.inject({ method: 'POST', url: path, payload, headers: bearer(who) });

  async function connect(who: string, at?: { lat: number; lng: number }) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${tokens[who]}`]);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    if (at) { c.send({ type: 'location', ...at }); await new Promise((r) => setTimeout(r, 50)); }
    return c;
  }

  async function book(rider: string, pickup: object, dropoff: object) {
    const res = await post('/v1/trips', { service_type: 'taxi', pickup, dropoff }, rider);
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  async function cleanup() {
    const trips = `SELECT id FROM trips WHERE customer_id IN ('${RIDER_A}', '${RIDER_B}')`;
    for (const t of ['refunds', 'driver_transfers', 'payments', 'receipts', 'trip_locations', 'qc_sales_transactions', 'driver_offers']) await db.query(`DELETE FROM ${t} WHERE trip_id IN (${trips})`);
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [[RIDER_A, RIDER_B]]);
    await purgeInspections(db, [DRIVER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]);
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await cleanup();
    await db.query(`INSERT INTO users (id, phone_e164, email) SELECT u, p, e FROM unnest($1::uuid[], $2::text[], $3::text[]) AS x(u, p, e)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email`,
    [USERS, PHONES, ['chain-a@example.test', 'chain-b@example.test', null]]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'taxi')`, [DRIVER, DRIVER_USER]);
    // A car with today's Pro Taxi vehicle inspection (needed for taxi offers in Quebec).
    const car = (await db.query(`INSERT INTO vehicles (owner_name, plate, vin, make, model, model_year, engine_type, registered_at)
      VALUES ('Test', 'CHN 007', $1, 'Toyota', 'Camry', 2022, 'hybrid', now()) RETURNING id`, [VIN])).rows[0].id;
    await db.query(`UPDATE drivers SET current_vehicle_id = $2 WHERE id = $1`, [DRIVER, car]);
    await insertCertification(db, DRIVER);
    const schema = bundledSchema(['CA-QC'], 'taxi_and_delivery')!;
    const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, j, key]);
    }
    await signIn(RIDER_A, 'rider');
    await signIn(RIDER_B, 'rider');
    await signIn(DRIVER_USER, 'driver');
    tokens[DRIVER] = tokens[DRIVER_USER]!;
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await cleanup();
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [USERS]);
    await app.close();
    await db.end();
  });

  it('offers the next ride to the driver finishing nearby, queues it, and frees it at the drop-off', async () => {
    const driver = await connect(DRIVER, LAC_LEAMY);
    const riderB = await connect(RIDER_B);

    // Ride A: matched, passenger aboard, heading to Hull centre.
    const a = await book(RIDER_A, LAC_LEAMY, HULL_CENTRE);
    const offerA = await driver.next((m) => m.type === 'offer' && m.trip.id === a.id);
    expect(offerA.chained).toBe(false);
    expect(offerA.timeout_sec).toBe(40); // the market's offer time (Paramètres), not a code default
    driver.send({ type: 'offer_response', trip_id: a.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.id === a.id && m.trip.status === 'matched');
    for (const status of ['arrived', 'in_progress']) expect((await post(`/v1/trips/${a.id}/status`, { status }, DRIVER)).statusCode).toBe(200);
    driver.send({ type: 'location', ...ON_THE_WAY });
    await new Promise((r) => setTimeout(r, 100));

    // Ride B starts ~730 m from A's drop-off: offered to the busy driver as a chained ride.
    const b = await book(RIDER_B, MUSEUM_OF_HISTORY, LAC_LEAMY);
    const offerB = await driver.next((m) => m.type === 'offer' && m.trip.id === b.id);
    expect(offerB.chained).toBe(true);
    // ~90 s to the drop-off + 60 s for it + ~90 s to the new pickup
    expect(offerB.eta_sec).toBeGreaterThan(180);
    expect(offerB.eta_sec).toBeLessThan(400);
    driver.send({ type: 'offer_response', trip_id: b.id, accept: true });

    const matched = await riderB.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect(matched.trip).toMatchObject({ id: b.id, driver_id: DRIVER, queued: true });
    expect((await driver.next((m) => m.type === 'trip' && m.trip.id === b.id)).trip.queued).toBe(true);

    // The rider's ETA counts the ride still aboard.
    driver.send({ type: 'location', ...ON_THE_WAY });
    const loc = await riderB.next((m) => m.type === 'driver_location' && m.trip_id === b.id);
    expect(loc.eta_sec).toBeGreaterThan(150);

    // One passenger at a time: B can't start before A's drop-off.
    // Its late-driver clock waits for that drop-off too.
    expect((await db.query(`SELECT matched_at IS NOT NULL AS m, transit_started_at FROM trips WHERE id = $1`, [b.id])).rows[0]).toEqual({ m: true, transit_started_at: null });
    const early = await post(`/v1/trips/${b.id}/status`, { status: 'arrived' }, DRIVER);
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe('finish_current_trip');

    // A second chained ride is not offered while B waits behind A.
    const state = await app.live.hub.store.get(DRIVER);
    expect(state?.waypoints).toHaveLength(3);

    // Drop-off: B becomes the current pickup for the driver and the rider.
    driver.send({ type: 'location', ...HULL_CENTRE });
    await new Promise((r) => setTimeout(r, 50));
    expect((await post(`/v1/trips/${a.id}/status`, { status: 'completed' }, DRIVER)).statusCode).toBe(200);
    const freed = await riderB.next((m) => m.type === 'trip' && m.trip.id === b.id && m.trip.status === 'matched');
    expect(freed.trip.queued).toBeUndefined();
    expect((await db.query(`SELECT transit_started_at IS NOT NULL AS started FROM trips WHERE id = $1`, [b.id])).rows[0].started).toBe(true);
    expect((await post(`/v1/trips/${b.id}/status`, { status: 'arrived' }, DRIVER)).statusCode).toBe(200);
  });

  it('reads the offer time and chaining from the market the trip was booked under', async () => {
    const trip = (await db.query(`SELECT id, market_setting_id FROM trips WHERE customer_id = $1 LIMIT 1`, [RIDER_A])).rows[0];
    expect(trip.market_setting_id).toBeTruthy();
    // A market version dated in the future (never picked for new bookings), pointed at by this trip only.
    const v = (await db.query(
      `INSERT INTO market_settings (jurisdiction_id, version, effective_from, operator_code, brand, platform_fee, receipt, tax, dispatch)
       SELECT jurisdiction_id, 90000 + floor(random() * 9000)::int, 'infinity', operator_code, brand, platform_fee, receipt, tax,
              '{"offer_timeout_sec": 35, "chain_enabled": false, "chain_radius_m": 800}'
         FROM market_settings WHERE id = $1 RETURNING id`, [trip.market_setting_id])).rows[0].id;
    try {
      await db.query(`UPDATE trips SET market_setting_id = $2 WHERE id = $1`, [trip.id, v]);
      expect(await app.live.dispatcher.configFor(trip.id)).toMatchObject({ offer_timeout_sec: 35, chain_enabled: false, chain_radius_m: 800 });
    } finally {
      await db.query(`UPDATE trips SET market_setting_id = $2 WHERE id = $1`, [trip.id, trip.market_setting_id]);
      await db.query(`DELETE FROM market_settings WHERE id = $1`, [v]);
    }
  });

  it('applies the market’s out-of-city charge only when the driver comes from another city and the ride doesn’t end there', async () => {
    // The rule itself: a different origin city, and not back to it. null = outside every city on file.
    expect(outOfCity('CA-ON-OTTAWA', 'CA-QC-GATINEAU', 'CA-QC-GATINEAU')).toBe(true);
    expect(outOfCity('CA-ON-OTTAWA', 'CA-QC-GATINEAU', null)).toBe(true);
    expect(outOfCity('CA-ON-OTTAWA', 'CA-QC-GATINEAU', 'CA-ON-OTTAWA')).toBe(false);
    expect(outOfCity('CA-QC-GATINEAU', 'CA-QC-GATINEAU', 'CA-ON-OTTAWA')).toBe(false);
    expect(outOfCity(null, 'CA-QC-GATINEAU', 'CA-QC-GATINEAU')).toBe(true);

    const trip = (await db.query(`SELECT id, market_setting_id FROM trips WHERE customer_id = $1 LIMIT 1`, [RIDER_B])).rows[0];
    const row = (await app.live.dispatcher.trip(trip.id))!; // Museum of History -> Lac Leamy, both Gatineau
    // Empty in Paramètres (the default): never a charge.
    expect(await app.live.dispatcher.applyDispatchCharge(row, RIDEAU_CENTRE)).toBeNull();
    const v = (await db.query(
      `INSERT INTO market_settings (jurisdiction_id, version, effective_from, operator_code, brand, platform_fee, receipt, tax, dispatch)
       SELECT jurisdiction_id, 90000 + floor(random() * 9000)::int, 'infinity', operator_code, brand, platform_fee, receipt, tax,
              '{"offer_timeout_sec": 20, "chain_enabled": true, "chain_radius_m": null, "out_of_city_cents": 650}'
         FROM market_settings WHERE id = $1 RETURNING id`, [trip.market_setting_id])).rows[0].id;
    try {
      await db.query(`UPDATE trips SET market_setting_id = $2 WHERE id = $1`, [trip.id, v]);
      // Driver sets off from Ottawa to a Gatineau pickup and drop-off: charged, shown to both sides.
      expect(await app.live.dispatcher.applyDispatchCharge(row, RIDEAU_CENTRE)).toMatchObject({
        code: 'OUT_OF_CITY_DISPATCH', amount_cents: 650, origin_city: 'CA-ON-OTTAWA', pickup_city: 'CA-QC-GATINEAU', dropoff_city: 'CA-QC-GATINEAU',
      });
      const charged = (await app.live.dispatcher.trip(trip.id))!;
      expect(charged.dispatch_charge?.amount_cents).toBe(650);
      // Driver already in Gatineau: none (and the earlier one is cleared).
      expect(await app.live.dispatcher.applyDispatchCharge(row, HULL_CENTRE)).toBeNull();
      expect((await app.live.dispatcher.trip(trip.id))!.dispatch_charge).toBeNull();
      // Parcels never.
      expect(await app.live.dispatcher.applyDispatchCharge({ ...row, service_type: 'parcel' }, RIDEAU_CENTRE)).toBeNull();
    } finally {
      await db.query(`UPDATE trips SET market_setting_id = $2, dispatch_charge = NULL WHERE id = $1`, [trip.id, trip.market_setting_id]);
      await db.query(`DELETE FROM market_settings WHERE id = $1`, [v]);
    }
  });
});
