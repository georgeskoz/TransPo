// End-to-end live dispatch over real websockets against PostgreSQL + PostGIS (migrated + seeded).
// Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { parcelPhoto } from './parcel-photo';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 }; // Ottawa
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 }; // Ottawa, ~700 m from Parliament
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 }; // Ottawa, ~2.8 km
const MUSEUM_OF_HISTORY = { lat: 45.43, lng: -75.7092 }; // Gatineau
const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 }; // Gatineau

const RIDER = '10000000-0000-0000-0000-0000000000b1';
const D = {
  ottawa: '20000000-0000-0000-0000-0000000000b1', // Ottawa taxi licence
  gatineau: '20000000-0000-0000-0000-0000000000b2', // Quebec taxi licence
  courier: '20000000-0000-0000-0000-0000000000b3', // delivery only
  ottawa2: '20000000-0000-0000-0000-0000000000b4', // second Ottawa taxi, farther away
};
const USERS = ['10000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-0000000000b3', '10000000-0000-0000-0000-0000000000b4', '10000000-0000-0000-0000-0000000000b5'];
const PHONES = ['+18195550201', '+18195550202', '+18195550203', '+18195550204', '+18195550205'];
const USER_OF: Record<string, string> = { [RIDER]: USERS[0]!, [D.ottawa]: USERS[1]!, [D.gatineau]: USERS[2]!, [D.courier]: USERS[3]!, [D.ottawa2]: USERS[4]! };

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
  offers() { return this.msgs.filter((m) => m.type === 'offer'); }
}

describe.skipIf(!url)('live dispatch (PostGIS + websockets)', () => {
  const db = createPool(url);
  const app = buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } },
  });
  let base = '';
  const open: WebSocket[] = [];
  const tokens: Record<string, string> = {}; // rider user id or driver id -> access token

  async function signIn(id: string, role: 'rider' | 'driver') {
    const phone = PHONES[USERS.indexOf(USER_OF[id]!)]!;
    const start = await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    tokens[id] = res.json().access_token;
  }
  const bearer = (id: string) => ({ authorization: `Bearer ${tokens[id]}` });

  function socket(id?: string) {
    return new WebSocket(`${base.replace('http', 'ws')}/v1/live`, id ? ['transpo.v1', `bearer.${tokens[id]}`] : undefined);
  }

  async function connect(_role: 'driver' | 'rider', id: string, at?: { lat: number; lng: number }) {
    const ws = socket(id);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    if (at) {
      c.send({ type: 'location', ...at });
      await new Promise((r) => setTimeout(r, 50));
    }
    return c;
  }

  const post = (path: string, payload: object, headers: Record<string, string>) =>
    app.inject({ method: 'POST', url: path, payload, headers });

  async function requestTrip(body: object) {
    const res = await post('/v1/trips', body, bearer(RIDER));
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  async function grant(driverId: string, schemaCode: string, cls: string) {
    const schema = bundledSchema([schemaCode], cls)!;
    const { rows } = await db.query(`SELECT id FROM jurisdictions WHERE code = $1`, [schemaCode]);
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [driverId, rows[0].id, key]);
    }
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]);
    await db.query(`INSERT INTO users (id, phone_e164) SELECT * FROM unnest($1::uuid[], $2::text[])
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164`, [USERS, PHONES]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES
      ($1, $5, 'taxi_and_delivery', true, 'approved', 'taxi'),
      ($2, $6, 'taxi_and_delivery', true, 'approved', 'taxi'),
      ($3, $7, 'delivery_only', false, 'approved', 'parcel'),
      ($4, $8, 'taxi_and_delivery', true, 'approved', 'taxi')`, [D.ottawa, D.gatineau, D.courier, D.ottawa2, ...USERS.slice(1)]);
    await grant(D.ottawa, 'CA-ON-OTTAWA', 'taxi_and_delivery');
    await grant(D.ottawa2, 'CA-ON-OTTAWA', 'taxi_and_delivery');
    await grant(D.gatineau, 'CA-QC', 'taxi_and_delivery');
    await grant(D.courier, 'CA', 'delivery_only');
    await signIn(RIDER, 'rider');
    for (const id of Object.values(D)) await signIn(id, 'driver');
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    await db.query(`UPDATE drivers SET active_mode = CASE WHEN driver_class = 'delivery_only' THEN 'parcel' ELSE 'taxi' END WHERE id = ANY($1)`, [Object.values(D)]);
    for (const id of Object.values(D)) await app.live.hub.store.remove(id);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [USERS]);
    await app.close();
    await db.end();
  });

  it('rejects a socket without an identity', async () => {
    const ws = socket();
    open.push(ws);
    const c = new Client(ws);
    expect(await c.next((m) => m.type === 'error')).toEqual({ type: 'error', error: 'unauthenticated' });
  });

  it('rejects a forged token', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', 'bearer.not-a-real-token']);
    open.push(ws);
    expect(await new Client(ws).next((m) => m.type === 'error')).toEqual({ type: 'error', error: 'unauthenticated' });
  });

  it('opens the rider feed for a rider session and the driver feed for a driver session', async () => {
    const rider = await connect('rider', RIDER);
    const driver = await connect('driver', D.courier);
    expect(rider.ws.protocol).toBe('transpo.v1');
    // A rider token cannot answer offers: its frames are ignored.
    rider.send({ type: 'offer_response', trip_id: '00000000-0000-0000-0000-000000000000', accept: true });
    rider.send({ type: 'ping' });
    expect(await rider.next((m) => m.type === 'pong')).toEqual({ type: 'pong' });
    driver.send({ type: 'ping' });
    expect(await driver.next((m) => m.type === 'pong')).toEqual({ type: 'pong' });
  });

  it('runs a taxi ride end to end: offer, accept, live location, arrived, aboard, completed', async () => {
    const rider = await connect('rider', RIDER);
    const driver = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, pickup_address: 'Parliament Hill' });

    const offer = await driver.next((m) => m.type === 'offer');
    expect(offer.trip).toMatchObject({ id: trip.id, service_type: 'taxi', pickup_address: 'Parliament Hill' });
    expect(offer.trip.payout_cents).toBeGreaterThan(0);
    expect(offer.timeout_sec).toBe(1);
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true });

    const matched = await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect(matched.trip.driver_id).toBe(D.ottawa);
    expect(matched.trip.payout_cents).toBeUndefined(); // riders never see the driver's payout
    expect(matched.trip.eta_sec).toBeGreaterThan(0); // minutes to pickup from the first message
    expect(matched.trip.driver).toMatchObject({ vehicle: null });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');

    driver.send({ type: 'location', lat: 45.4245, lng: -75.6965 });
    const loc = await rider.next((m) => m.type === 'driver_location');
    expect(loc).toMatchObject({ trip_id: trip.id, lat: 45.4245 });
    expect(loc.eta_sec).toBeGreaterThan(0);

    const hdr = bearer(D.ottawa);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, hdr)).statusCode).toBe(409); // no skipping
    for (const status of ['arrived', 'in_progress', 'completed']) {
      const res = await post(`/v1/trips/${trip.id}/status`, { status }, hdr);
      expect(res.statusCode).toBe(200);
      await rider.next((m) => m.type === 'trip' && m.trip.status === status);
    }
    expect((await post(`/v1/trips/${trip.id}/cancel`, {}, bearer(RIDER))).statusCode).toBe(409);
  });

  it('keeps taxis on their own side: a Quebec taxi next to an Ottawa pickup is never offered it', async () => {
    const qc = await connect('driver', D.gatineau, PARLIAMENT); // standing right at the pickup
    const on = await connect('driver', D.ottawa, LANSDOWNE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LAC_LEAMY });
    const offer = await on.next((m) => m.type === 'offer');
    expect(offer.trip.id).toBe(trip.id);
    on.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await on.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect(qc.offers()).toHaveLength(0);
  });

  it('offers the next closest driver after a decline and a timeout, then gives up', async () => {
    const rider = await connect('rider', RIDER);
    const near = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const far = await connect('driver', D.ottawa2, LANSDOWNE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });

    const first = await near.next((m) => m.type === 'offer');
    expect(far.offers()).toHaveLength(0);
    near.send({ type: 'offer_response', trip_id: first.trip.id, accept: false });

    await far.next((m) => m.type === 'offer'); // ignore it: the 1 s timer runs out
    await far.next((m) => m.type === 'offer_withdrawn' && m.reason === 'timeout', 3000);
    const done = await rider.next((m) => m.type === 'trip' && m.trip.status === 'unfulfilled', 3000);
    expect(done.trip.id).toBe(trip.id);
    expect(done.trip.unfulfilled_reason).toBe('no_answer');
    const row = (await db.query(`SELECT unfulfilled_reason, dispatch_diagnosis FROM trips WHERE id = $1`, [trip.id])).rows[0];
    expect(row.unfulfilled_reason).toBe('no_answer');
    const issues = Object.fromEntries(row.dispatch_diagnosis.drivers.map((d: Msg) => [d.driver_id, d.issue]));
    expect(issues[D.ottawa]).toBe('offered_no_answer');
    expect(issues[D.ottawa2]).toBe('offered_no_answer');
  });

  it('keeps a parked driver matchable through app keep-alives, and says why when nobody could take a ride', async () => {
    const rider = await connect('rider', RIDER);
    const parked = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    // No GPS fix for 2 minutes (the phone has not moved): the app's ping keeps the position fresh.
    parked.send({ type: 'ping' });
    await parked.next((m) => m.type === 'pong');
    const ready = await app.inject({ method: 'GET', url: '/v1/drivers/me/readiness', headers: bearer(D.ottawa) });
    expect(ready.json()).toMatchObject({ ready: true, checks: { approved: true, online: true, gps: true, connected: true, inspection: true } });

    // A driver online without any GPS fix yet: the diagnosis names it.
    await connect('driver', D.ottawa2);
    await post('/v1/drivers/me/mode', { mode: 'offline' }, bearer(D.ottawa));
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    const done = await rider.next((m) => m.type === 'trip' && m.trip.status === 'unfulfilled');
    expect(done.trip.id).toBe(trip.id);
    expect(done.trip.unfulfilled_reason).toBe('no_drivers_nearby');
    const detail = (await db.query(`SELECT dispatch_diagnosis FROM trips WHERE id = $1`, [trip.id])).rows[0].dispatch_diagnosis;
    expect(detail.drivers.find((d: Msg) => d.driver_id === D.ottawa2)?.issue).toBe('no_gps');
    expect(detail.drivers.find((d: Msg) => d.driver_id === D.ottawa)).toBeUndefined(); // offline: not counted
    const noGps = await app.inject({ method: 'GET', url: '/v1/drivers/me/readiness', headers: bearer(D.ottawa2) });
    expect(noGps.json()).toMatchObject({ ready: false, checks: { gps: false, connected: true } });
    await post('/v1/drivers/me/mode', { mode: 'taxi' }, bearer(D.ottawa));
  });

  it('offers the whole fleet at once when nobody is within the search radius; the first to accept gets it', async () => {
    const KANATA = { lat: 45.3088, lng: -75.8987 }; // ~19 km from Parliament
    const ORLEANS = { lat: 45.4697, lng: -75.5153 }; // ~15 km the other way
    const rider = await connect('rider', RIDER);
    const a = await connect('driver', D.ottawa, KANATA);
    const b = await connect('driver', D.ottawa2, ORLEANS);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    // Both far drivers get it at the same time.
    const [oa] = await Promise.all([a.next((m) => m.type === 'offer'), b.next((m) => m.type === 'offer')]);
    a.send({ type: 'offer_response', trip_id: oa.trip.id, accept: true });
    const matched = await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect(matched.trip.driver_id).toBe(D.ottawa);
    expect((await b.next((m) => m.type === 'offer_withdrawn')).reason).toBe('taken');
    // Taken by someone else is not counted against the other driver.
    const rec = await db.query(`SELECT result FROM driver_offers WHERE trip_id = $1 AND driver_id = $2`, [trip.id, D.ottawa2]);
    expect(rec.rows).toHaveLength(0);
  });

  it('skips drivers who are offline and taxi trips for delivery-only couriers', async () => {
    const rider = await connect('rider', RIDER);
    const courier = await connect('driver', D.courier, RIDEAU_CENTRE);
    const taxi = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    await post('/v1/drivers/me/mode', { mode: 'offline' }, bearer(D.ottawa));
    await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'unfulfilled');
    expect(courier.offers()).toHaveLength(0);
    expect(taxi.offers()).toHaveLength(0);
  });

  it('lets a courier cross the river for a parcel and needs the PIN to complete', async () => {
    const rider = await connect('rider', RIDER);
    const courier = await connect('driver', D.courier, MUSEUM_OF_HISTORY); // Quebec side
    const trip = await requestTrip({
      service_type: 'parcel', pickup: RIDEAU_CENTRE, dropoff: LAC_LEAMY,
      parcel: { size: 'medium', weight_kg: 3, recipient_name: 'Marie', recipient_phone: '8195550100' },
    });
    const offer = await courier.next((m) => m.type === 'offer');
    expect(offer.trip.parcel).toMatchObject({ size: 'medium', recipient_name: 'Marie' });
    courier.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');

    const hdr = bearer(D.courier);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'arrived' }, hdr)).statusCode).toBe(200);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'picked_up', photo_key: await parcelPhoto(app, trip.id, hdr) }, hdr)).statusCode).toBe(200);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, hdr)).statusCode).toBe(400);
    const wrong = trip.delivery_pin === '1234' ? '4321' : '1234';
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: wrong }, hdr)).json().error).toBe('wrong_delivery_pin');
    const ok = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: trip.delivery_pin, photo_key: await parcelPhoto(app, trip.id, hdr) }, hdr);
    expect(ok.json().status).toBe('completed');
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'completed');
    expect(await app.live.hub.store.get(D.courier)).toMatchObject({ active_trip_type: 'none', load_units: 0, waypoints: [] });
  });

  it('withdraws the live offer when the rider cancels', async () => {
    const driver = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    const offer = await driver.next((m) => m.type === 'offer');
    // Time left as a duration, so the phone's clock doesn't matter.
    expect(offer.expires_in_ms).toBeGreaterThan(500);
    expect(offer.expires_in_ms).toBeLessThanOrEqual(1000);
    const res = await post(`/v1/trips/${trip.id}/cancel`, {}, bearer(RIDER));
    expect(res.json().status).toBe('cancelled');
    await driver.next((m) => m.type === 'offer_withdrawn' && m.reason === 'trip_cancelled');
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true }); // too late
    await driver.next((m) => m.type === 'offer_withdrawn' && m.trip_id === trip.id);
    await app.live.dispatcher.settle();
    expect((await app.live.dispatcher.trip(trip.id))!.status).toBe('cancelled');
  });

  it('lets the rider cancel a trip that already ended: answers with the trip, not an error', async () => {
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    await app.live.dispatcher.settle(); // no driver online: unfulfilled
    const late = await post(`/v1/trips/${trip.id}/cancel`, { reason: 'changed_plans' }, bearer(RIDER));
    expect(late.statusCode).toBe(200);
    expect(late.json().status).toBe('unfulfilled');
    await db.query(`UPDATE trips SET status = 'requested' WHERE id = $1`, [trip.id]);
    for (let i = 0; i < 2; i++) { // a second tap is fine too, and logged once
      const res = await post(`/v1/trips/${trip.id}/cancel`, { reason: 'changed_plans' }, bearer(RIDER));
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('cancelled');
    }
    expect((await db.query(`SELECT count(*)::int AS n FROM trip_cancellations WHERE trip_id = $1`, [trip.id])).rows[0].n).toBe(1);
    await db.query(`UPDATE trips SET status = 'in_progress' WHERE id = $1`, [trip.id]);
    expect((await post(`/v1/trips/${trip.id}/cancel`, { reason: 'changed_plans' }, bearer(RIDER))).statusCode).toBe(409);
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE id = $1`, [trip.id]);
  });

  it('sends a reconnecting rider their active trip', async () => {
    const driver = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    const ws = socket(RIDER);
    open.push(ws);
    const hello = await new Client(ws).next((m) => m.type === 'hello');
    const active = hello.trips.filter((t: Msg) => t.status !== 'completed');
    expect(active).toEqual([expect.objectContaining({ id: trip.id, status: 'matched', driver_id: D.ottawa, driver_location: RIDEAU_CENTRE })]);
    // Rides that ended in the last hours and are not rated yet come too (receipt, tip, rating after reopening the app).
    const ended = hello.trips.filter((t: Msg) => t.status === 'completed');
    expect(ended.length).toBeGreaterThan(0);
    expect(ended.length).toBeLessThanOrEqual(3);
  });
});
