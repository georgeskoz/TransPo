// Two API instances sharing one Redis and one database, as in production behind a load balancer.
// The rider talks to one instance, the driver to the other. Needs DATABASE_URL and REDIS_URL.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { RedisKV } from '../src/live/kv';
import { bundledSchema } from '../src/schemas';

const url = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 };
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };

const RIDER = '10000000-0000-0000-0000-0000000001b1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000001b2';
const DRIVER = '20000000-0000-0000-0000-0000000001b2';
const USERS = [RIDER, DRIVER_USER];
const PHONES = ['+18195550741', '+18195550742'];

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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url || !redisUrl)('two API instances sharing Redis', () => {
  const db = createPool(url);
  const prefix = `tp:test:${randomUUID()}:`;
  const kvs = [RedisKV.fromUrl(redisUrl!), RedisKV.fromUrl(redisUrl!)];
  const make = (i: number) => buildApp({
    db, routes: fixedRoute,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { kv: kvs[i], prefix, rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 2 } },
  });
  const A = make(0);
  const B = make(1);
  const base: string[] = [];
  const open: WebSocket[] = [];
  const tokens: Record<string, string> = {};

  async function signIn(userId: string, role: 'rider' | 'driver') {
    const phone = PHONES[USERS.indexOf(userId)]!;
    const start = await A.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role } });
    const { challenge_id, dev_code } = start.json();
    const res = await A.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code: dev_code } });
    tokens[userId] = res.json().access_token;
  }
  const bearer = (userId: string) => ({ authorization: `Bearer ${tokens[userId]}` });

  async function connect(i: number, userId: string, at?: { lat: number; lng: number }) {
    const ws = new WebSocket(`${base[i]!.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${tokens[userId]}`]);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    if (at) { c.send({ type: 'location', ...at }); await wait(100); }
    return c;
  }

  beforeAll(async () => {
    for (const app of [A, B]) {
      await app.listen({ port: 0, host: '127.0.0.1' });
      await app.live.hub.ready;
      const addr = app.server.address();
      base.push(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`);
    }
    await db.query(`DELETE FROM trips WHERE customer_id = $1`, [RIDER]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]);
    await db.query(`INSERT INTO users (id, phone_e164) SELECT * FROM unnest($1::uuid[], $2::text[])
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164`, [USERS, PHONES]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'taxi')`, [DRIVER, DRIVER_USER]);
    const schema = bundledSchema(['CA-ON-OTTAWA'], 'taxi_and_delivery')!;
    const { rows } = await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`);
    for (const key of permitFieldKeys(schema)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, rows[0].id, key]);
    }
    await signIn(RIDER, 'rider');
    await signIn(DRIVER_USER, 'driver');
  });

  beforeEach(async () => {
    open.splice(0).forEach((ws) => ws.close());
    await wait(150);
    await Promise.all([A.live.dispatcher.settle(), B.live.dispatcher.settle()]);
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await wait(50);
    await Promise.all([A.close(), B.close()]);
    await Promise.all(kvs.map((k) => k.close()));
    await db.end();
  });

  it('matches a rider on one instance with a driver on the other, and streams the ride across', async () => {
    const rider = await connect(0, RIDER);
    const driver = await connect(1, DRIVER_USER, RIDEAU_CENTRE);

    // Instance A sees the driver that connected to instance B.
    expect(await A.live.hub.location(DRIVER)).toEqual(RIDEAU_CENTRE);
    expect(await A.live.hub.isConnected(DRIVER)).toBe(true);

    // The rider books on A; A runs dispatch; the offer reaches the driver's socket on B.
    const res = await A.inject({ method: 'POST', url: '/v1/trips', headers: bearer(RIDER), payload: { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, pickup_address: 'Parliament Hill' } });
    expect(res.statusCode).toBe(201);
    const tripId = res.json().trip_id ?? res.json().id;
    const offer = await driver.next((m) => m.type === 'offer');
    expect(offer.trip.id).toBe(tripId);

    // Starting dispatch again on B (e.g. a duplicate payment webhook there) does not offer twice.
    B.live.dispatcher.start(tripId);
    await B.live.dispatcher.settle();

    // The driver answers on B; A's waiting offer resolves; both apps hear "matched".
    driver.send({ type: 'offer_response', trip_id: tripId, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    await A.live.dispatcher.settle();
    expect(driver.msgs.filter((m) => m.type === 'offer')).toHaveLength(0);

    // Driver's GPS goes to B; the rider on A sees the car move.
    driver.send({ type: 'location', lat: 45.4245, lng: -75.6960 });
    const loc = await rider.next((m) => m.type === 'driver_location');
    expect(loc).toMatchObject({ trip_id: tripId, lat: 45.4245, lng: -75.696 });

    // Status changes through B reach the rider on A.
    const arrived = await B.inject({ method: 'POST', url: `/v1/trips/${tripId}/status`, headers: bearer(DRIVER_USER), payload: { status: 'arrived' } });
    expect(arrived.statusCode).toBe(200);
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'arrived');
    expect((await A.live.hub.activeTrips(DRIVER)).map((t) => t.trip_id)).toEqual([tripId]);
  });

  it('a rider cancelling on one instance withdraws the offer that the other instance is waiting on', async () => {
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    await A.live.hub.resetTrips(DRIVER);
    const driver = await connect(1, DRIVER_USER, RIDEAU_CENTRE);
    const res = await A.inject({ method: 'POST', url: '/v1/trips', headers: bearer(RIDER), payload: { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE } });
    const tripId = res.json().trip_id ?? res.json().id;
    await driver.next((m) => m.type === 'offer');
    const cancel = await B.inject({ method: 'POST', url: `/v1/trips/${tripId}/cancel`, headers: bearer(RIDER) });
    expect(cancel.statusCode).toBe(200);
    const gone = await driver.next((m) => m.type === 'offer_withdrawn');
    expect(gone).toMatchObject({ trip_id: tripId, reason: 'trip_cancelled' });
    await A.live.dispatcher.settle();
    // The driver is free again for the next trip.
    expect(await A.live.hub.store.isLocked(DRIVER)).toBe(false);
  });

  it('a driver whose app closed on one instance counts as gone for the offer running on the other', async () => {
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    const driver = await connect(1, DRIVER_USER, RIDEAU_CENTRE);
    const res = await A.inject({ method: 'POST', url: '/v1/trips', headers: bearer(RIDER), payload: { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE } });
    const tripId = res.json().trip_id ?? res.json().id;
    await driver.next((m) => m.type === 'offer');
    const t0 = Date.now();
    driver.ws.close(); // no push token: the open offer ends now, not at its 2 s timeout
    await A.live.dispatcher.settle();
    expect(Date.now() - t0).toBeLessThan(1500);
    const { rows } = await db.query(`SELECT status FROM trips WHERE id = $1`, [tripId]);
    expect(rows[0].status).toBe('unfulfilled');
  });
});
