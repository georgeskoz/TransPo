// Live GPS, trip trail and push notifications, end to end against PostgreSQL + PostGIS.
// Run with DATABASE_URL set; skipped otherwise.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { MemoryPushSender } from '../src/push';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };

const PARLIAMENT = { lat: 45.4236, lng: -75.7009 };
const RIDEAU_CENTRE = { lat: 45.4255, lng: -75.6925 }; // ~700 m from Parliament
const LANSDOWNE = { lat: 45.4019, lng: -75.6835 };
const NEAR_PARLIAMENT = { lat: 45.4240, lng: -75.6990 }; // ~150 m: inside the 400 m "driver nearby" circle

const RIDER = '10000000-0000-0000-0000-0000000000c1';
const RIDER2 = '10000000-0000-0000-0000-0000000000c3';
const DRIVER = '20000000-0000-0000-0000-0000000000c1';
const DRIVER_USER = '10000000-0000-0000-0000-0000000000c2';
const USERS = [RIDER, DRIVER_USER, RIDER2];
const PHONES = ['+18195550301', '+18195550302', '+18195550303'];

const RIDER_TOKEN = 'ExponentPushToken[rider-c1-aaaaaaaaaaaa]';
const DRIVER_TOKEN = 'ExponentPushToken[driver-c1-bbbbbbbbbbb]';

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

describe.skipIf(!url)('live GPS and push notifications', () => {
  const db = createPool(url);
  const push = new MemoryPushSender();
  const app = buildApp({
    db, routes: fixedRoute, push,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live: { rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 3 } },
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
    return res.json().access_token as string;
  }
  const bearer = (userId: string) => ({ authorization: `Bearer ${tokens[userId]}` });
  const post = (path: string, payload: object, userId: string) => app.inject({ method: 'POST', url: path, payload, headers: bearer(userId) });
  const get = (path: string, userId: string) => app.inject({ method: 'GET', url: path, headers: bearer(userId) });

  async function connect(userId: string, at?: { lat: number; lng: number }) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/live`, ['transpo.v1', `bearer.${tokens[userId]}`]);
    open.push(ws);
    const c = new Client(ws);
    await c.next((m) => m.type === 'hello');
    if (at) { c.send({ type: 'location', ...at }); await wait(50); }
    return c;
  }

  const settle = async () => { await app.live.notifier!.settle(); await app.live.settleTrail(); };
  const sentTo = (token: string) => push.sent.filter((m) => m.to === token);

  async function requestTrip() {
    const res = await post('/v1/trips', { service_type: 'taxi', pickup: PARLIAMENT, dropoff: LANSDOWNE, pickup_address: 'Parliament Hill' }, RIDER);
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [[RIDER, RIDER2]]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]); // sign-in rate limit
    await db.query(`DELETE FROM push_tokens WHERE user_id = ANY($1)`, [USERS]);
    await db.query(`INSERT INTO users (id, phone_e164) SELECT * FROM unnest($1::uuid[], $2::text[])
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, locale = 'fr-CA'`, [USERS, PHONES]);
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
    await wait(50);
    await app.live.dispatcher.settle();
    await settle();
    await db.query(`UPDATE trips SET status = 'cancelled' WHERE customer_id = $1 AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDER]);
    await app.live.hub.resetTrips(DRIVER);
    await app.live.hub.store.remove(DRIVER);
    await db.query(`DELETE FROM push_tokens WHERE user_id = ANY($1)`, [USERS]);
    app.live.notifier!.forgetReachable(DRIVER);
    push.sent = [];
    push.dead.clear();
  });

  afterAll(async () => {
    open.forEach((ws) => ws.close());
    await app.live.dispatcher.settle();
    await settle();
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [[RIDER, RIDER2]]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [USERS]);
    await app.close();
    await db.end();
  });

  it('registers push tokens, refuses anything that is not an Expo token, and moves a token between accounts', async () => {
    expect((await post('/v1/push-tokens', { token: 'not-a-token' }, RIDER)).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/push-tokens', payload: { token: RIDER_TOKEN } })).statusCode).toBe(401);
    expect((await post('/v1/push-tokens', { token: RIDER_TOKEN, platform: 'ios' }, RIDER)).statusCode).toBe(201);
    expect((await post('/v1/push-tokens', { token: RIDER_TOKEN, platform: 'ios' }, RIDER)).statusCode).toBe(201); // idempotent

    // Same phone, another account signs in: the device now belongs to them only.
    await signIn(RIDER2, 'rider');
    await post('/v1/push-tokens', { token: RIDER_TOKEN, platform: 'ios' }, RIDER2);
    expect((await app.live.notifier!.devices(RIDER, 'rider')).tokens).toEqual([]);
    expect((await app.live.notifier!.devices(RIDER2, 'rider')).tokens).toEqual([RIDER_TOKEN]);

    expect((await app.inject({ method: 'DELETE', url: `/v1/push-tokens/${encodeURIComponent(RIDER_TOKEN)}`, headers: bearer(RIDER2) })).statusCode).toBe(204);
    expect((await app.live.notifier!.devices(RIDER2, 'rider')).tokens).toEqual([]);
  });

  for (const service of ['taxi', 'parcel'] as const) {
    it(`tells the rider when the driver cancels (${service}): new search, then for good`, async () => {
      const j = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'`)).rows[0].id;
      const tariff = (await db.query(`SELECT id FROM tariff_profiles LIMIT 1`)).rows[0].id;
      const tax = (await db.query(`SELECT id FROM tax_profiles LIMIT 1`)).rows[0].id;
      const matched = async () => (await db.query(
        `INSERT INTO trips (service_type, customer_id, driver_id, jurisdiction_id, tariff_id, tax_profile_id, pickup_point, dropoff_point, status, total_cents, requested_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'SRID=4326;POINT(-75.70 45.42)', 'SRID=4326;POINT(-75.68 45.40)', 'matched', 1500, now()) RETURNING id`,
        [service, RIDER, DRIVER, j, tariff, tax])).rows[0].id as string;
      const who = service === 'taxi' ? 'chauffeur' : 'coursier';
      await post('/v1/push-tokens', { token: RIDER_TOKEN, platform: 'ios' }, RIDER);
      const rider = await connect(RIDER);

      const first = await matched();
      expect((await post(`/v1/trips/${first}/driver-cancel`, { reason: 'vehicle_problem' }, DRIVER_USER)).json().outcome).toBe('redispatched');
      expect((await rider.next((m) => m.type === 'trip' && m.trip.id === first && m.trip.status === 'requested')).trip.driver_cancelled).toBe(true);
      await app.live.dispatcher.settle();
      await settle();
      const [cancel, nobody] = sentTo(RIDER_TOKEN);
      expect(cancel).toMatchObject({ title: `Votre ${who} a annulé`, data: { trip_id: first, status: 'requested', driver_cancelled: true } });
      // "Nobody available" must not replace the cancel on the phone.
      expect(nobody!.data).toMatchObject({ status: 'unfulfilled' });
      expect(nobody!.collapseId).not.toBe(cancel!.collapseId);

      push.sent = [];
      const second = await matched();
      expect((await post(`/v1/trips/${second}/driver-cancel`, { reason: 'unsafe' }, DRIVER_USER)).json().outcome).toBe('cancelled');
      expect((await rider.next((m) => m.type === 'trip' && m.trip.id === second)).trip).toMatchObject({ status: 'cancelled', cancelled_by: 'driver' });
      await settle();
      expect(sentTo(RIDER_TOKEN)).toHaveLength(1);
      expect(sentTo(RIDER_TOKEN)[0]).toMatchObject({ title: service === 'taxi' ? 'Course annulée' : 'Livraison annulée', data: { status: 'cancelled', driver_cancelled: true } });

      // The app was closed: both are still there when it opens again.
      const back = await app.live.dispatcher.endedTripsForRider(RIDER);
      expect(back.map((t) => t.id)).toEqual(expect.arrayContaining([first, second]));
      await db.query(`DELETE FROM trips WHERE id = ANY($1)`, [[first, second]]);
    });
  }

  it('streams the driver to the rider, records the trail and pushes each step of the ride in French', async () => {
    await post('/v1/push-tokens', { token: RIDER_TOKEN, platform: 'android' }, RIDER);
    const rider = await connect(RIDER);
    const driver = await connect(DRIVER_USER, RIDEAU_CENTRE);
    const trip = await requestTrip();
    driver.send({ type: 'offer_response', trip_id: (await driver.next((m) => m.type === 'offer')).trip.id, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    await settle();
    expect(sentTo(RIDER_TOKEN).map((m) => m.title)).toEqual(['Chauffeur en route']);
    expect(sentTo(RIDER_TOKEN)[0]).toMatchObject({ channelId: 'trips', data: { type: 'trip', trip_id: trip.id, status: 'matched' } });
    expect(sentTo(RIDER_TOKEN)[0]!.body).toMatch(/Arrivée dans environ \d+ min/);

    // Background batch: three fixes 15 s apart, heading to the pickup. The newest one is shown live.
    const t0 = Date.now() - 45_000;
    const res = await post('/v1/drivers/me/location', { locations: [
      { lat: 45.4252, lng: -75.6940, heading: 270, timestamp: t0 },
      { lat: 45.4248, lng: -75.6960, heading: 270, timestamp: t0 + 15_000 },
      { ...NEAR_PARLIAMENT, heading: 265, speed_kmh: 22, accuracy_m: 8, timestamp: t0 + 30_000 },
    ] }, DRIVER_USER);
    expect(res.statusCode).toBe(200);
    const loc = await rider.next((m) => m.type === 'driver_location' && m.lat === NEAR_PARLIAMENT.lat);
    expect(loc).toMatchObject({ trip_id: trip.id, heading: 265 });
    expect(loc.eta_sec).toBeLessThanOrEqual(120);

    // "Almost there" goes out once, not on every fix.
    driver.send({ type: 'location', lat: 45.42395, lng: -75.6995 });
    await rider.next((m) => m.type === 'driver_location' && m.lat === 45.42395);
    await settle();
    expect(sentTo(RIDER_TOKEN).map((m) => m.title)).toEqual(['Chauffeur en route', 'Votre chauffeur arrive']);
    expect(sentTo(RIDER_TOKEN)[1]).toMatchObject({ body: 'Il est à moins de 400 m. Préparez-vous.', data: { nearby: true }, interruptionLevel: 'time-sensitive' });

    for (const status of ['arrived', 'in_progress', 'completed']) {
      expect((await post(`/v1/trips/${trip.id}/status`, { status }, DRIVER_USER)).statusCode).toBe(200);
    }
    await settle();
    // No push for in_progress: the rider is in the car.
    expect(sentTo(RIDER_TOKEN).map((m) => m.title)).toEqual(['Chauffeur en route', 'Votre chauffeur arrive', 'Votre chauffeur est arrivé', 'Course terminée']);
    expect(sentTo(RIDER_TOKEN)[2]).toMatchObject({ priority: 'high', interruptionLevel: 'time-sensitive' });

    const path = await get(`/v1/trips/${trip.id}/path`, RIDER);
    expect(path.statusCode).toBe(200);
    const points = path.json().points as { lat: number; at: number }[];
    expect(points.length).toBeGreaterThanOrEqual(3);
    expect(points.map((p) => p.at)).toEqual([...points.map((p) => p.at)].sort((a, b) => a - b));
    expect((await get(`/v1/trips/${trip.id}/path`, DRIVER_USER)).statusCode).toBe(200);
    await signIn(RIDER2, 'rider');
    expect((await get(`/v1/trips/${trip.id}/path`, RIDER2)).statusCode).toBe(404); // someone else's trip
  });

  it('sends "driver nearby" at the distance set for the market, only once, and never after "arrived"', async () => {
    await post('/v1/push-tokens', { token: RIDER_TOKEN }, RIDER);
    const rider = await connect(RIDER);
    const driver = await connect(DRIVER_USER, LANSDOWNE);
    const trip = await requestTrip();
    driver.send({ type: 'offer_response', trip_id: (await driver.next((m) => m.type === 'offer')).trip.id, accept: true });
    await rider.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    // Staff widen it to 800 m for the market this trip was booked under.
    const ms = (await db.query(`SELECT market_setting_id AS id FROM trips WHERE id = $1`, [trip.id])).rows[0].id;
    const row = ms ? ms : (await db.query(`INSERT INTO market_settings (jurisdiction_id, version, brand, platform_fee, receipt, tax, rider_alerts)
      SELECT id, 9000, '{}', '{}', '{}', '{}', '{"nearby_m": 800}' FROM jurisdictions WHERE code = 'CA-ON-OTTAWA' RETURNING id`)).rows[0].id;
    const before = (await db.query(`SELECT rider_alerts FROM market_settings WHERE id = $1`, [row])).rows[0].rider_alerts;
    try {
      await db.query(`UPDATE market_settings SET rider_alerts = '{"nearby_m": 800}' WHERE id = $1`, [row]);
      await db.query(`UPDATE trips SET market_setting_id = $2 WHERE id = $1`, [trip.id, row]);
      // ~1.1 km from the pickup: nothing yet.
      driver.send({ type: 'location', lat: 45.43, lng: -75.69 });
      await rider.next((m) => m.type === 'driver_location' && m.lat === 45.43);
      await settle();
      expect(sentTo(RIDER_TOKEN).map((m) => m.title)).toEqual(['Chauffeur en route']);
      // A vague fix (accuracy 400 m) doesn't count.
      driver.send({ type: 'location', lat: 45.4256, lng: -75.6926, accuracy_m: 400 });
      await rider.next((m) => m.type === 'driver_location' && m.lat === 45.4256);
      await settle();
      expect(sentTo(RIDER_TOKEN)).toHaveLength(1);
      driver.send({ type: 'location', lat: 45.4255, lng: -75.6926, accuracy_m: 10 });
      await rider.next((m) => m.type === 'driver_location' && m.lat === 45.4255);
      driver.send({ type: 'location', ...NEAR_PARLIAMENT });
      await rider.next((m) => m.type === 'driver_location' && m.lat === NEAR_PARLIAMENT.lat);
      await settle();
      expect(sentTo(RIDER_TOKEN).map((m) => m.body)).toEqual([expect.stringMatching(/Arrivée/), 'Il est à moins de 800 m. Préparez-vous.']);
      expect((await post(`/v1/trips/${trip.id}/status`, { status: 'arrived' }, DRIVER_USER)).statusCode).toBe(200);
      driver.send({ type: 'location', ...PARLIAMENT });
      await rider.next((m) => m.type === 'driver_location' && m.lat === PARLIAMENT.lat);
      await settle();
      expect(sentTo(RIDER_TOKEN).map((m) => m.title)).toEqual(['Chauffeur en route', 'Votre chauffeur arrive', 'Votre chauffeur est arrivé']);
    } finally {
      await db.query(`UPDATE trips SET market_setting_id = $2 WHERE id = $1`, [trip.id, ms]);
      if (ms) await db.query(`UPDATE market_settings SET rider_alerts = $2 WHERE id = $1`, [row, before]);
      else await db.query(`DELETE FROM market_settings WHERE id = $1`, [row]);
    }
  });

  it('uses the rider’s language', async () => {
    await db.query(`UPDATE users SET locale = 'en-CA' WHERE id = $1`, [RIDER]);
    try {
      await post('/v1/push-tokens', { token: RIDER_TOKEN }, RIDER);
      const trip = await requestTrip(); // no driver online: unfulfilled after one round
      await app.live.dispatcher.settle();
      await settle();
      expect(sentTo(RIDER_TOKEN)).toEqual([expect.objectContaining({ title: 'No drivers available', data: { type: 'trip', trip_id: trip.id, status: 'unfulfilled' } })]);
    } finally {
      await db.query(`UPDATE users SET locale = 'fr-CA' WHERE id = $1`, [RIDER]);
    }
  });

  it('ignores stale background fixes', async () => {
    await connect(DRIVER_USER);
    const old = Date.now() - 10 * 60_000;
    await post('/v1/drivers/me/location', { locations: [{ ...RIDEAU_CENTRE, timestamp: old }] }, DRIVER_USER);
    expect(await app.live.hub.location(DRIVER)).toBeNull();
    await post('/v1/drivers/me/location', { ...RIDEAU_CENTRE, timestamp: Date.now() }, DRIVER_USER);
    expect(await app.live.hub.location(DRIVER)).toEqual(RIDEAU_CENTRE);
  });

  it('rings with the tone picked on the phone', async () => {
    const reg = await post('/v1/push-tokens', { token: DRIVER_TOKEN, platform: 'ios', offer_sound: 'offer_ring_bells' }, DRIVER_USER);
    expect(reg.statusCode).toBe(201);
    const driver = await connect(DRIVER_USER, RIDEAU_CENTRE);
    driver.send({ type: 'app_state', state: 'background' });
    await wait(50);
    const trip = await requestTrip();
    await driver.next((m) => m.type === 'offer');
    await settle();
    expect(sentTo(DRIVER_TOKEN)[0]).toMatchObject({ sound: 'offer_ring_bells.wav', channelId: 'offer_ring_bells', data: { type: 'offer', trip_id: trip.id } });
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: false });
    await app.live.dispatcher.settle();
    await settle();
    expect((await post('/v1/push-tokens', { token: DRIVER_TOKEN, offer_sound: '../x' }, DRIVER_USER)).statusCode).toBe(400);
  });

  it('pushes an offer to a driver whose app is in the background, and shows it again when they open the app', async () => {
    await post('/v1/push-tokens', { token: DRIVER_TOKEN, platform: 'android' }, DRIVER_USER);
    let driver = await connect(DRIVER_USER, RIDEAU_CENTRE);
    driver.send({ type: 'app_state', state: 'background' });
    await wait(50);
    const trip = await requestTrip();
    await driver.next((m) => m.type === 'offer'); // still sent on the socket, in case it is alive
    await settle();
    const offerPush = sentTo(DRIVER_TOKEN);
    expect(offerPush).toHaveLength(1);
    expect(offerPush[0]).toMatchObject({ title: 'Nouvelle course', priority: 'high', channelId: 'offer_ring', sound: 'offer_ring.wav', data: { type: 'offer', trip_id: trip.id } });
    expect(offerPush[0]!.ttl).toBeLessThanOrEqual(3);

    // The OS kills the socket; the offer stays open. The driver taps the notification.
    driver.ws.close();
    await wait(100);
    driver = await connect(DRIVER_USER);
    const again = await driver.next((m) => m.type === 'offer');
    expect(again.trip.id).toBe(trip.id);
    driver.send({ type: 'offer_response', trip_id: trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    await settle();
    expect(sentTo(DRIVER_TOKEN)).toHaveLength(1); // no duplicate offer push
  });

  it('offers by push to a driver tracked only in the background (no socket at all)', async () => {
    await post('/v1/push-tokens', { token: DRIVER_TOKEN }, DRIVER_USER);
    expect((await post('/v1/drivers/me/location', { ...RIDEAU_CENTRE, timestamp: Date.now() }, DRIVER_USER)).statusCode).toBe(200);
    const trip = await requestTrip();
    await wait(100);
    await settle();
    expect(sentTo(DRIVER_TOKEN).map((m) => m.data?.trip_id)).toEqual([trip.id]);
    const driver = await connect(DRIVER_USER);
    expect((await driver.next((m) => m.type === 'offer')).trip.id).toBe(trip.id);
  });

  it('counts a closed app as a timeout for a driver who cannot get pushes', async () => {
    const driver = await connect(DRIVER_USER, RIDEAU_CENTRE);
    const trip = await requestTrip();
    await driver.next((m) => m.type === 'offer');
    driver.ws.close();
    await app.live.dispatcher.settle();
    expect((await app.live.dispatcher.trip(trip.id))!.status).toBe('unfulfilled');
  });

  it('tells the driver by push when the rider cancels', async () => {
    await post('/v1/push-tokens', { token: DRIVER_TOKEN }, DRIVER_USER);
    const driver = await connect(DRIVER_USER, RIDEAU_CENTRE);
    const trip = await requestTrip();
    driver.send({ type: 'offer_response', trip_id: (await driver.next((m) => m.type === 'offer')).trip.id, accept: true });
    await driver.next((m) => m.type === 'trip' && m.trip.status === 'matched');
    expect((await post(`/v1/trips/${trip.id}/cancel`, {}, RIDER)).statusCode).toBe(200);
    await settle();
    expect(sentTo(DRIVER_TOKEN).at(-1)).toMatchObject({ title: 'Course annulée', data: { status: 'cancelled' } });
  });

  it('stops sending to uninstalled apps and to signed-out devices', async () => {
    await post('/v1/push-tokens', { token: RIDER_TOKEN }, RIDER);
    push.dead.add(RIDER_TOKEN);
    await requestTrip();
    await app.live.dispatcher.settle();
    await settle();
    const { rows } = await db.query(`SELECT disabled_at FROM push_tokens WHERE token = $1`, [RIDER_TOKEN]);
    expect(rows[0].disabled_at).not.toBeNull();
    expect((await app.live.notifier!.devices(RIDER, 'rider')).tokens).toEqual([]);

    // Re-registering (app reinstalled) turns it back on; signing out turns it off again.
    push.dead.clear();
    await post('/v1/push-tokens', { token: RIDER_TOKEN }, RIDER);
    expect((await app.live.notifier!.devices(RIDER, 'rider')).tokens).toEqual([RIDER_TOKEN]);
    await post('/v1/auth/logout', {}, RIDER);
    expect((await app.live.notifier!.devices(RIDER, 'rider')).tokens).toEqual([]);
    await signIn(RIDER, 'rider');
  });
});
