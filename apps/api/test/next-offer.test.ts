// One driver, two riders asking at the same time (Mr. Kozah 2026-12-25): as soon as the driver is done with
// the first request (cancelled, declined, expired), the other waiting one is offered, not at its next round.
// Needs DATABASE_URL. Ids f1-series, phones +1819555098x.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { permitFieldKeys } from '@transpo/onboarding';
import { buildApp, createPool, type RouteProvider } from '../src/app';
import { bundledSchema } from '../src/schemas';
import { insertCertification, purgeInspections } from './inspection-helper';

const url = process.env.DATABASE_URL;
const fixedRoute: RouteProvider = { async route() { return { distance_m: 5_000, duration_s: 600 }; } };
const MUSEUM = { lat: 45.43, lng: -75.7092 }; // Gatineau
const LAC_LEAMY = { lat: 45.4416, lng: -75.7314 };
const RIDERS = ['10000000-0000-0000-0000-0000000000f1', '10000000-0000-0000-0000-0000000000f2'];
const DRIVER_USER = '10000000-0000-0000-0000-0000000000f3';
const DRIVER = '20000000-0000-0000-0000-0000000000f1';
const USERS = [...RIDERS, DRIVER_USER];
const PHONES = ['+18195550981', '+18195550982', '+18195550983'];
const VIN = '1HGCHANE7X0000098';

type Msg = Record<string, any>;
/** Well under the pause between rounds (6 s here), so only the "driver is free" signal can explain it. */
const AT_ONCE_MS = 1_500;

describe.skipIf(!url)('next waiting request (PostGIS + websockets)', () => {
  const db = createPool(url);
  const make = (live: object) => buildApp({
    db, routes: fixedRoute, push: null,
    auth: { secret: 'test-secret-test-secret-test-secret-1234', sender: { async send() {} }, exposeCodes: true },
    live,
  });
  const app = make({ rounds: 3, retryDelayMs: 6_000, config: { offer_timeout_sec: 3 } });
  // Already in its last round: must still wait for the driver who is answering the other request.
  const lastRound = make({ rounds: 1, retryDelayMs: 0, config: { offer_timeout_sec: 3 } });
  const tokens: string[] = [];
  const msgs: Msg[] = [];
  let ws: WebSocket | undefined;

  const auth = (i: number) => ({ authorization: `Bearer ${tokens[i]}` });
  async function until(pred: (m: Msg) => boolean, ms: number) {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
      const m = msgs.find(pred);
      if (m) { msgs.splice(msgs.indexOf(m), 1); return m; }
    }
    throw new Error(`timed out; got ${JSON.stringify(msgs.map((m) => m.type))}`);
  }
  const offer = (ms = 4_000) => until((m) => m.type === 'offer', ms);

  /** Driver online, both riders ask; returns the trip the driver is offered and the one left waiting. */
  async function twoRequests(a: typeof app) {
    const addr = a.server.address() as { port: number };
    ws = new WebSocket(`ws://127.0.0.1:${addr.port}/v1/live`, ['transpo.v1', `bearer.${tokens[2]}`]);
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    await until((m) => m.type === 'hello', 4_000);
    ws.send(JSON.stringify({ type: 'location', ...MUSEUM }));
    await new Promise((r) => setTimeout(r, 100));
    const trips: { id: string; rider: number }[] = await Promise.all([0, 1].map(async (rider) => {
      const res = await a.inject({ method: 'POST', url: '/v1/trips', headers: auth(rider), payload: { service_type: 'taxi', pickup: MUSEUM, dropoff: LAC_LEAMY } });
      expect(res.statusCode).toBe(201);
      return { id: res.json().id, rider };
    }));
    const first = (await offer()).trip.id;
    await new Promise((r) => setTimeout(r, 400)); // the other one has found the driver taken by now
    expect(msgs.filter((m) => m.type === 'offer')).toHaveLength(0);
    return { offered: trips.find((t) => t.id === first)!, waiting: trips.find((t) => t.id !== first)! };
  }
  const cancel = (a: typeof app, t: { id: string; rider: number }) => a.inject({ method: 'POST', url: `/v1/trips/${t.id}/cancel`, headers: auth(t.rider), payload: {} });
  const answer = (id: string, accept: boolean) => ws!.send(JSON.stringify({ type: 'offer_response', trip_id: id, accept }));

  const clean = async () => {
    await db.query(`DELETE FROM trips WHERE customer_id = ANY($1)`, [RIDERS]);
    await purgeInspections(db, [DRIVER]);
    await db.query(`UPDATE drivers SET current_vehicle_id = NULL WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM vehicles WHERE vin = $1`, [VIN]);
    await db.query(`DELETE FROM drivers WHERE id = $1`, [DRIVER]);
    await db.query(`DELETE FROM auth_sessions WHERE user_id = ANY($1)`, [USERS]);
    await db.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [PHONES]);
  };

  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    await lastRound.listen({ port: 0, host: '127.0.0.1' });
    await clean();
    await db.query(`INSERT INTO users (id, phone_e164, email) SELECT u, p, 'next-' || right(p, 3) || '@example.test' FROM unnest($1::uuid[], $2::text[]) x(u, p)
      ON CONFLICT (id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164`, [USERS, PHONES]);
    await db.query(`INSERT INTO drivers (id, user_id, driver_class, taxi_approved, status, active_mode) VALUES ($1, $2, 'taxi_and_delivery', true, 'approved', 'taxi')`, [DRIVER, DRIVER_USER]);
    const qc = (await db.query(`SELECT id FROM jurisdictions WHERE code = 'CA-QC'`)).rows[0].id;
    for (const key of permitFieldKeys(bundledSchema(['CA-QC'], 'taxi_and_delivery')!)) {
      await db.query(`INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, verified_status) VALUES ($1, $2, $3, 'verified')`, [DRIVER, qc, key]);
    }
    // A car with today's Pro Taxi vehicle inspection (needed for taxi offers in Quebec).
    const car = (await db.query(`INSERT INTO vehicles (owner_name, plate, vin, make, model, model_year, engine_type, registered_at)
      VALUES ('Test', 'NXT 001', $1, 'Toyota', 'Camry', 2022, 'hybrid', now()) RETURNING id`, [VIN])).rows[0].id;
    await db.query(`UPDATE drivers SET current_vehicle_id = $2 WHERE id = $1`, [DRIVER, car]);
    await insertCertification(db, DRIVER);
    for (const [i, phone] of PHONES.entries()) {
      const s = (await app.inject({ method: 'POST', url: '/v1/auth/otp/start', payload: { phone, role: i === 2 ? 'driver' : 'rider' } })).json();
      tokens[i] = (await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: s.challenge_id, code: s.dev_code } })).json().access_token;
    }
  });

  afterEach(async () => {
    const { rows } = await db.query(`SELECT id, customer_id FROM trips WHERE customer_id = ANY($1) AND status NOT IN ('completed', 'cancelled', 'unfulfilled')`, [RIDERS]);
    for (const a of [app, lastRound]) for (const t of rows) await cancel(a, { id: t.id, rider: RIDERS.indexOf(t.customer_id) });
    ws?.close();
    msgs.length = 0;
    await new Promise((r) => setTimeout(r, 100));
    for (const a of [app, lastRound]) { await a.live.dispatcher.settle(); await a.live.hub.store.remove(DRIVER); }
  });

  afterAll(async () => { await clean(); await app.close(); await lastRound.close(); await db.end(); });

  it('rider cancels while the driver is being asked: the other request is offered at once', async () => {
    const { offered, waiting } = await twoRequests(app);
    expect((await cancel(app, offered)).statusCode).toBe(200);
    expect((await offer(AT_ONCE_MS)).trip.id).toBe(waiting.id);
    answer(waiting.id, true);
    await until((m) => m.type === 'trip' && m.trip.id === waiting.id && m.trip.status === 'matched', 2_000);
  });

  it('rider cancels after the driver accepted: the other request is offered at once', async () => {
    const { offered, waiting } = await twoRequests(app);
    answer(offered.id, true);
    await until((m) => m.type === 'trip' && m.trip.status === 'matched', 2_000);
    expect((await cancel(app, offered)).statusCode).toBe(200);
    expect((await offer(AT_ONCE_MS)).trip.id).toBe(waiting.id);
  });

  it('driver declines: the other request is offered at once', async () => {
    const { offered, waiting } = await twoRequests(app);
    answer(offered.id, false);
    expect((await offer(AT_ONCE_MS)).trip.id).toBe(waiting.id);
  });

  it('offer expires: a request in its last round waited for that driver and is offered at once', async () => {
    const { waiting } = await twoRequests(lastRound);
    await until((m) => m.type === 'offer_withdrawn' && m.reason === 'timeout', 4_000);
    expect((await offer(AT_ONCE_MS)).trip.id).toBe(waiting.id);
  });
});
