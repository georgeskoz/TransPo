// End-to-end live dispatch over real websockets against PostgreSQL + PostGIS (migrated + seeded).
// Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';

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
  const app = buildApp({ db, routes: fixedRoute, live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 1 } } });
  let base = '';
  const open: WebSocket[] = [];

  async function connect(role: 'driver' | 'rider', id: string, at?: { lat: number; lng: number }) {
    const q = role === 'driver' ? `role=driver&driver_id=${id}` : `role=rider&user_id=${id}`;
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live?${q}`);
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
    const res = await post('/v1/trips', body, { 'x-user-id': RIDER });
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
    await db.query(`INSERT INTO users (id) SELECT unnest($1::uuid[]) ON CONFLICT DO NOTHING`, [USERS]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES
      ($1, $5, 'taxi_and_delivery', true, 'approved', 'taxi'),
      ($2, $6, 'taxi_and_delivery', true, 'approved', 'taxi'),
      ($3, $7, 'delivery_only', false, 'approved', 'parcel'),
      ($4, $8, 'taxi_and_delivery', true, 'approved', 'taxi')`, [D.ottawa, D.gatineau, D.courier, D.ottawa2, ...USERS.slice(1)]);
    await grant(D.ottawa, 'CA-ON-OTTAWA', 'taxi_and_delivery');
    await grant(D.ottawa2, 'CA-ON-OTTAWA', 'taxi_and_delivery');
    await grant(D.gatineau, 'CA-QC', 'taxi_and_delivery');
    await grant(D.courier, 'CA', 'delivery_only');
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await new Promise((r) => setTimeout(r, 50));
    await app.live.dispatcher.settle();
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    await db.query(`UPDATE drivers SET active_mode = CASE WHEN driver_class = 'delivery_only' THEN 'parcel' ELSE 'taxi' END WHERE id = ANY($1)`, [Object.values(D)]);
    for (const id of Object.values(D)) app.live.hub.store.remove(id);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = ANY($1)`, [Object.values(D)]);
    await app.close();
    await db.end();
  });

  it('rejects a socket without an identity', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`);
    open.push(ws);
    const c = new Client(ws);
    expect(await c.next((m) => m.type === 'error')).toEqual({ type: 'error', error: 'unauthenticated' });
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
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');

    driver.send({ type: 'location', lat: 45.4245, lng: -75.6965 });
    const loc = await rider.next((m) => m.type === 'driver_location');
    expect(loc).toMatchObject({ trip_id: trip.id, lat: 45.4245 });
    expect(loc.eta_sec).toBeGreaterThan(0);

    const hdr = { 'x-driver-id': D.ottawa };
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, hdr)).statusCode).toBe(409); // no skipping
    for (const status of ['arrived', 'in_progress', 'completed']) {
      const res = await post(`/v1/trips/${trip.id}/status`, { status }, hdr);
      expect(res.statusCode).toBe(200);
      await rider.next((m) => m.type === 'trip' && m.trip.status === status);
    }
    expect((await post(`/v1/trips/${trip.id}/cancel`, {}, { 'x-user-id': RIDER })).statusCode).toBe(409);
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
  });

  it('skips drivers who are offline and taxi trips for delivery-only couriers', async () => {
    const rider = await connect('rider', RIDER);
    const courier = await connect('driver', D.courier, RIDEAU_CENTRE);
    const taxi = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    await post('/v1/drivers/me/mode', { mode: 'offline' }, { 'x-driver-id': D.ottawa });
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

    const hdr = { 'x-driver-id': D.courier };
    for (const status of ['arrived', 'picked_up']) expect((await post(`/v1/trips/${trip.id}/status`, { status }, hdr)).statusCode).toBe(200);
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed' }, hdr)).statusCode).toBe(400);
    const wrong = trip.delivery_pin === '1234' ? '4321' : '1234';
    expect((await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: wrong }, hdr)).json().error).toBe('wrong_delivery_pin');
    const ok = await post(`/v1/trips/${trip.id}/status`, { status: 'completed', pin: trip.delivery_pin }, hdr);
    expect(ok.json().status).toBe('completed');
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'completed');
    expect(app.live.hub.store.get(D.courier)).toMatchObject({ active_trip_type: 'none', load_units: 0, waypoints: [] });
  });

  it('withdraws the live offer when the rider cancels', async () => {
    const driver = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    await driver.next((m) => m.type === 'offer');
    const res = await post(`/v1/trips/${trip.id}/cancel`, {}, { 'x-user-id': RIDER });
    expect(res.json().status).toBe('cancelled');
    await driver.next((m) => m.type === 'offer_withdrawn' && m.reason === 'trip_cancelled');
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true }); // too late
    await driver.next((m) => m.type === 'offer_withdrawn' && m.trip_id === trip.id);
    await app.live.dispatcher.settle();
    expect((await app.live.dispatcher.trip(trip.id))!.status).toBe('cancelled');
  });

  it('sends a reconnecting rider their active trip', async () => {
    const driver = await connect('driver', D.ottawa, RIDEAU_CENTRE);
    const trip = await requestTrip({ service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE });
    await driver.next((m) => m.type === 'offer');
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live?role=rider&user_id=${RIDER}`);
    open.push(ws);
    const hello = await new Client(ws).next((m) => m.type === 'hello');
    expect(hello.trips).toEqual([expect.objectContaining({ id: trip.id, status: 'matched', driver_id: D.ottawa, driver_location: RIDEAU_CENTRE })]);
  });
});
