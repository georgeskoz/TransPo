import type { TextSender } from '../parcels';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import type pg from 'pg';
import { z } from 'zod';
import { canTransition, checkDriverCancel, checkRiderCancel, DELAY_MIN, delayLevel, driverCancelOutcome, noShowAllowedAt, pickupRules, type DriverCancelReason, type EtaProvider, type TripStatus } from '@transpo/dispatch';
import { checkMeter, type CheckedMeter, type MeterPause, type MeterReading } from '@transpo/pricing';
import type { Repo } from '../repo';
import { LiveHub } from './hub';
import type { LiveKV } from './kv';
import { Dispatcher, parcelLoad, toLiveTrip, type DispatcherOptions, type TripRow } from './dispatcher';

/** How often the late-driver check runs. */
export const DELAY_CHECK_MS = 30_000;
import { ClientMessage, type ServerMessage } from './protocol';
import { requireAuth, requireDriver, requireRole } from '../auth';
import { OFFER_SOUNDS, isExpoPushToken, NEARBY_DEFAULT_M, NEARBY_MAX_M, Notifier } from '../push';
import { haversineM } from '@transpo/dispatch';
import type { PaymentsService } from '../payments/service';
import { ProofError, recordDelivery, recordPickup } from '../parcels';
import type { ObjectStore } from '../storage';

export interface LiveOptions extends DispatcherOptions { staleAfterMs?: number; eta?: EtaProvider; kv?: LiveKV; prefix?: string }

/** One GPS fix. `at` is epoch ms on the device (background batches arrive late). */
export interface Fix { lat: number; lng: number; heading?: number | null; speed_kmh?: number | null; accuracy_m?: number | null; at?: number }

/** Fixes vaguer than this don't trigger "driver is nearby" (a jumpy GPS could fire it early). */
const NEARBY_MAX_ACCURACY_M = 150;
/** The rider's running meter is updated at most this often. */
export const METER_RELAY_MS = 5_000;
/** Trail sampling while on a trip. */
const CRUMB_MIN_MS = 10_000;
const CRUMB_MIN_M = 20;
/** Background fixes older than this are history, not position. */
const MAX_FIX_AGE_MS = 120_000;

/**
 * Who is on the other end of a socket: the signed-in session (see bearerToken in auth.ts).
 * A rider session opens the rider feed, a driver session with a driver profile the driver feed.
 */
async function liveIdentity(req: FastifyRequest, db: pg.Pool): Promise<{ role: 'driver' | 'rider'; id: string } | null> {
  const a = req.auth;
  if (!a) return null;
  if (a.role === 'rider') return { role: 'rider', id: a.userId };
  if (a.role === 'driver') {
    const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
    return d ? { role: 'driver', id: d.id } : null;
  }
  return null;
}

const uuid = z.string().uuid();
const StatusBody = z.object({
  status: z.enum(['arrived', 'in_progress', 'picked_up', 'completed']),
  /** Parcels: a photo of the parcel at the pickup and at the drop-off, plus the recipient's PIN when proof_required asks for it. */
  pin: z.string().regex(/^\d{4}$/).optional(),
  photo_key: z.string().max(200).optional(),
  /** Taxi: the phone meter's reading at drop-off. Checked against the GPS trail; the rider pays the checked meter. */
  meter: z.object({ distance_m: z.number().int().min(0).max(1_000_000), wait_seconds: z.number().int().min(0).max(86_400) }).optional(),
  /** Taxi drop-off: paid in cash to the driver (the card hold is released). collected_cents = what the driver took. */
  payment: z.object({ method: z.enum(['card', 'cash']), collected_cents: z.number().int().min(0).max(10_000_000).optional() }).optional(),
  /** Taxi: when the driver paused the meter (epoch ms; to = null for a pause still on at drop-off). */
  pauses: z.array(z.object({ from: z.number().int().positive(), to: z.number().int().positive().nullable() })).max(100).optional(),
});

/** Pauses as stored: each one closed (a pause still on at drop-off ends at drop-off), sorted. */
export function closePauses(raw: unknown, endedAt: number): MeterPause[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p) => p && Number.isFinite(p.from)).map((p) => ({ from: Number(p.from), to: p.to == null ? endedAt : Math.max(Number(p.from), Number(p.to)) }))
    .sort((a, b) => a.from - b.from);
}
const FixBody = z.object({
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).nullish(), speed_kmh: z.number().min(0).max(300).nullish(), accuracy_m: z.number().min(0).nullish(),
  /** Epoch ms when the device took the fix. */
  timestamp: z.number().int().positive().optional(),
});
/** One fix, or a batch from the background task (expo-location delivers several at once). */
const LocationBody = z.union([FixBody, z.object({ locations: z.array(FixBody).min(1).max(100) })]);
const PushTokenBody = z.object({ token: z.string().max(200).refine(isExpoPushToken, 'not an Expo push token'), platform: z.enum(['ios', 'android', 'web']).optional(), offer_sound: z.enum(OFFER_SOUNDS).optional() });

/** Live dispatch: websocket feed, driver location, offers, and trip status changes. */
export function registerLive(app: FastifyInstance, deps: { db: pg.Pool; repo: Repo; store: ObjectStore; options?: LiveOptions; notifier?: Notifier | null; payments?: PaymentsService | null; texts?: TextSender }) {
  const hub = new LiveHub({ kv: deps.options?.kv, prefix: deps.options?.prefix, staleAfterMs: deps.options?.staleAfterMs, eta: deps.options?.eta, log: (m, e) => app.log.error(e, m) });
  const dispatcher = new Dispatcher(deps.db, deps.repo, hub, deps.options);
  const { db } = deps;
  const notifier = deps.notifier ?? undefined;
  hub.notifier = notifier;
  hub.texts = deps.texts;

  // Driver -> last recorded trail point. Per instance: a driver whose fixes reach two instances
  // gets a few extra trail points, which the meter check tolerates.
  const lastCrumb = new Map<string, Fix & { at: number }>();

  // Trip -> "driver is nearby" distance from the market settings it was booked under.
  const nearbyM = new Map<string, number>();
  async function nearbyDistance(tripId: string): Promise<number> {
    const hit = nearbyM.get(tripId);
    if (hit != null) return hit;
    const v = Number((await db.query(
      `SELECT (m.rider_alerts->>'nearby_m')::int AS m FROM trips t LEFT JOIN market_settings m ON m.id = t.market_setting_id WHERE t.id = $1`,
      [tripId])).rows[0]?.m);
    const m = Number.isFinite(v) && v > 0 ? v : NEARBY_DEFAULT_M;
    if (nearbyM.size > 10_000) nearbyM.clear();
    nearbyM.set(tripId, m);
    return m;
  }
  const crumbWrites = new Set<Promise<unknown>>();

  /**
   * Driver location from any channel: moves them in the matching index, streams the position
   * to their riders, records the trip trail, and sends "almost there" once.
   */
  async function onLocation(driverId: string, fixes: Fix[]) {
    const now = Date.now();
    const fresh = fixes.filter((f) => f.at == null || now - f.at <= MAX_FIX_AGE_MS);
    const latest = fresh.reduce<Fix | undefined>((a, f) => (!a || (f.at ?? now) >= (a.at ?? now) ? f : a), undefined);
    const active = latest ? await hub.updateLocation(driverId, latest.lat, latest.lng) : await hub.activeTrips(driverId);
    if (!active.length) return;
    if (latest) {
      for (const t of active) {
        // A parcel on a run of several: counted through the stops before it.
        const run = t.service_type === 'parcel' ? await hub.runEta(driverId, t.trip_id) : null;
        const eta = run ? run.eta_sec : t.picked_up ? await hub.etaTo(driverId, t.dropoff) : await hub.pickupEta(driverId, t.trip_id, t.pickup);
        await hub.toRider(t.customer_id, { type: 'driver_location', trip_id: t.trip_id, lat: latest.lat, lng: latest.lng, heading: latest.heading ?? null, eta_sec: eta, ...(run?.stops_before ? { stops_before: run.stops_before } : {}) });
        // "Your driver is nearby", once, when they come within the market's distance of the pickup
        // (not while a chained driver is still taking another passenger past it, or a courier has other stops first).
        if (notifier && !t.picked_up && !run?.stops_before && (latest.accuracy_m == null || latest.accuracy_m <= NEARBY_MAX_ACCURACY_M) && !(await hub.chainedBehind(driverId, t.trip_id))) {
          const d = haversineM(latest, t.pickup);
          if (d <= NEARBY_MAX_M) {
            const limit = await nearbyDistance(t.trip_id);
            if (d <= limit && (await hub.markNearby(t.trip_id))) {
              notifier.driverNearby({ id: t.trip_id, service_type: t.service_type, customer_id: t.customer_id, driver_id: driverId }, limit);
            }
          }
        }
      }
    }
    recordTrail(driverId, active.map((t) => t.trip_id), fixes);
  }

  function recordTrail(driverId: string, tripIds: string[], fixes: Fix[]) {
    const keep: (Fix & { at: number })[] = [];
    let last = lastCrumb.get(driverId);
    for (const f of [...fixes].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
      if (f.accuracy_m != null && f.accuracy_m > 100) continue; // too vague to draw
      const at = f.at ?? Date.now();
      if (last && (Math.abs(at - last.at) < CRUMB_MIN_MS || haversineM(last, f) < CRUMB_MIN_M)) continue;
      last = { ...f, at };
      keep.push(last);
    }
    if (!keep.length) return;
    lastCrumb.set(driverId, last!);
    const rows = tripIds.flatMap((trip) => keep.map((f) => [trip, f]));
    const w = db.query(
      `INSERT INTO trip_locations (trip_id, driver_id, point, heading, speed_kmh, accuracy_m, recorded_at)
       SELECT t, $1, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography, h, s, a, to_timestamp(at / 1000.0)
         FROM unnest($2::uuid[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::float8[]) AS x(t, lat, lng, h, s, a, at)`,
      [driverId, rows.map((r) => r[0]), rows.map((r) => (r[1] as Fix).lat), rows.map((r) => (r[1] as Fix).lng),
        rows.map((r) => (r[1] as Fix).heading ?? null), rows.map((r) => (r[1] as Fix).speed_kmh ?? null),
        rows.map((r) => (r[1] as Fix).accuracy_m ?? null), rows.map((r) => (r[1] as Fix & { at: number }).at)],
    ).catch((e) => app.log.error(e, 'trip trail write failed')).finally(() => crumbWrites.delete(w));
    crumbWrites.add(w);
  }

  /**
   * The driver app's running meter, passed on to the rider. Only for a taxi ride this driver has
   * aboard; at most one every METER_RELAY_MS per trip. The fare charged is still the API's own
   * check at drop-off; this is what the rider watches on the way.
   */
  const lastMeter = new Map<string, number>();
  async function relayMeter(driverId: string, m: { trip_id: string; distance_m: number; wait_seconds: number; fare_cents: number; paused?: boolean }) {
    const t = (await hub.activeTrips(driverId)).find((x) => x.trip_id === m.trip_id);
    if (!t || t.service_type !== 'taxi' || !t.picked_up || !t.customer_id) return;
    const now = Date.now();
    if (now - (lastMeter.get(m.trip_id) ?? 0) < METER_RELAY_MS && !m.paused) return;
    lastMeter.set(m.trip_id, now);
    if (lastMeter.size > 10_000) lastMeter.clear();
    await hub.toRider(t.customer_id, { type: 'meter', trip_id: m.trip_id, distance_m: Math.round(m.distance_m), wait_seconds: Math.round(m.wait_seconds), fare_cents: m.fare_cents, at: now, ...(m.paused ? { paused: true } : {}) });
  }

  /** Compares the phone meter with the trail since the meter started, and stores the result on the trip. */
  async function checkTripMeter(tripId: string, device: MeterReading | null, pauses?: MeterPause[]): Promise<CheckedMeter> {
    await settleTrail();
    if (pauses?.length) await db.query(`UPDATE trips SET meter_pauses = $2 WHERE id = $1`, [tripId, JSON.stringify(pauses)]);
    const t = (await db.query(
      `SELECT extract(epoch FROM COALESCE(started_at, requested_at)) * 1000 AS started, extract(epoch FROM COALESCE(completed_at, now())) * 1000 AS ended,
              meter_pauses FROM trips WHERE id = $1`, [tripId])).rows[0];
    const started = Number(t.started), ended = Number(t.ended);
    const trail = (await db.query(
      `SELECT ST_Y(point::geometry) AS lat, ST_X(point::geometry) AS lng, extract(epoch FROM recorded_at) * 1000 AS at, accuracy_m
         FROM trip_locations WHERE trip_id = $1 AND recorded_at >= to_timestamp($2 / 1000.0) ORDER BY recorded_at`,
      [tripId, started])).rows.map((r) => ({ lat: r.lat, lng: r.lng, at: Number(r.at), accuracy_m: r.accuracy_m }));
    // Pauses the driver made (the passenger pays nothing for them): the trail skips them too.
    const checked = checkMeter(device, trail, started, ended, closePauses(t.meter_pauses, ended));
    await db.query(`UPDATE trips SET meter = $2, distance_m = $3, wait_seconds = $4 WHERE id = $1`,
      [tripId, checked, checked.distance_m, checked.wait_seconds]);
    return checked;
  }

  /** Tests: wait for trail writes. */
  const settleTrail = async () => { while (crumbWrites.size) await Promise.all([...crumbWrites]); };

  app.register(async (scope) => {
  await scope.register(websocket);
  scope.get('/v1/live', { websocket: true }, async (socket, req) => {
    // Attach handlers before any await so early frames are not lost.
    const queue: string[] = [];
    let ready = false;
    let who: { role: 'driver' | 'rider'; id: string } | null = null;
    let gone = false;
    const handle = (raw: string) => {
      if (!who) return;
      let msg: ClientMessage;
      try { msg = ClientMessage.parse(JSON.parse(raw)); } catch {
        socket.send(JSON.stringify({ type: 'error', error: 'bad_message' } satisfies ServerMessage));
        return;
      }
      if (msg.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong' } satisfies ServerMessage));
        // A parked driver's phone sends no new GPS fix: the open app keeps them matchable.
        if (who.role === 'driver') { const id = who.id; chain = chain.then(() => hub.store.touch(id)).catch(() => undefined); }
        return;
      }
      if (who.role !== 'driver') return; // riders only listen
      const driverId = who.id;
      const at = Date.now();
      const work = () => msg.type === 'location' ? onLocation(driverId, [{ ...msg, at }])
        : msg.type === 'app_state' ? hub.setAppState(driverId, msg.state)
          : msg.type === 'meter' ? relayMeter(driverId, msg)
            : hub.respond(driverId, msg.trip_id, msg.accept).then((ok) => {
              if (!ok) socket.send(JSON.stringify({ type: 'offer_withdrawn', trip_id: msg.trip_id, reason: 'timeout' } satisfies ServerMessage));
            });
      // One socket's frames are handled in order (a fix, then an answer, then the next fix).
      chain = chain.then(work).catch((e) => app.log.error(e, 'live message failed'));
    };
    let chain: Promise<unknown> = Promise.resolve();
    socket.on('message', (data: { toString(): string }) => {
      const raw = data.toString();
      if (ready) handle(raw); else queue.push(raw);
    });
    let added: Promise<unknown> = Promise.resolve();
    socket.on('close', () => {
      gone = true;
      if (who) { const w = who; void added.then(() => hub.removeSocket(w.role, w.id, socket)).catch((e) => app.log.error(e, 'live socket close failed')); }
    });

    who = await liveIdentity(req, db);
    if (!who) {
      socket.send(JSON.stringify({ type: 'error', error: 'unauthenticated' } satisfies ServerMessage));
      socket.close(4401, 'unauthenticated');
      return;
    }
    if (gone) return;
    if (who.role === 'driver') {
      const profile = await dispatcher.refreshDriver(who.id);
      if (!profile) {
        socket.send(JSON.stringify({ type: 'error', error: 'driver_not_approved' } satisfies ServerMessage));
        socket.close(4403, 'driver_not_approved');
        return;
      }
      // Restore trips after an API restart.
      const active = await dispatcher.activeTripsFor('driver', who.id);
      await hub.resetTrips(who.id);
      for (const r of active) {
        await hub.attachTrip(who.id, {
          id: r.id, customer_id: r.customer_id, service_type: r.service_type, status: r.status,
          pickup: { lat: r.pickup_lat, lng: r.pickup_lng }, dropoff: { lat: r.dropoff_lat, lng: r.dropoff_lng }, ...parcelLoad(r),
        });
      }
      if (gone) return;
      added = hub.addSocket('driver', who.id, socket);
      await added;
      socket.send(JSON.stringify({ type: 'hello', role: 'driver', trips: active.map((r) => toLiveTrip(r, 'driver')), route: await hub.route(who.id) } satisfies ServerMessage));
      await hub.setAppState(who.id, 'active');
      // An offer still open (the driver tapped its notification): show it again.
      for (const m of await hub.liveOfferMessages(who.id)) socket.send(JSON.stringify(m));
      if (notifier) void notifier.refreshReachable(who.id).catch(() => undefined);
    } else {
      if (gone) return;
      added = hub.addSocket('rider', who.id, socket);
      await added;
      const active = await dispatcher.activeTripsFor('rider', who.id);
      // Plus rides that ended while the app was closed and still wait for the rider (receipt, tip, rating).
      const ended = await dispatcher.endedTripsForRider(who.id);
      socket.send(JSON.stringify({ type: 'hello', role: 'rider', trips: await Promise.all([...active, ...ended].map((r) => dispatcher.riderTrip(r))) } satisfies ServerMessage));
    }
    ready = true;
    queue.splice(0).forEach(handle);
  });
  });

  /** Driver home screen: is everything in place to receive ride offers (approval, inspection, GPS...)? */
  app.get('/v1/drivers/me/readiness', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return dispatcher.readiness(me.driverId);
  });

  // Background location (the app may be suspended with the socket closed).
  app.post('/v1/drivers/me/location', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const id = me.driverId;
    const body = LocationBody.parse(req.body);
    const fixes = ('locations' in body ? body.locations : [body]).map((f) => ({ ...f, at: f.timestamp }));
    if (!(await hub.profile(id)) && !(await dispatcher.refreshDriver(id))) return reply.status(403).send({ error: 'driver_not_approved' });
    // A driver tracking in the background can still get offers, by push.
    if (notifier) await notifier.refreshReachable(id).catch(() => false);
    await onLocation(id, fixes);
    return { ok: true };
  });

  // ---------------------------------------------------------------- push tokens
  // The app registers its Expo push token after sign-in; it is tied to that session.
  app.post('/v1/push-tokens', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    if (a.role !== 'rider' && a.role !== 'driver') return reply.status(403).send({ error: 'forbidden' });
    const { token, platform, offer_sound } = PushTokenBody.parse(req.body);
    await db.query(
      `INSERT INTO push_tokens (token, user_id, session_id, app_role, platform, offer_sound) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id, app_role = EXCLUDED.app_role,
         platform = EXCLUDED.platform, offer_sound = EXCLUDED.offer_sound, updated_at = now(), disabled_at = NULL`, [token, a.userId, a.sessionId, a.role, platform ?? null, offer_sound ?? null]);
    if (a.role === 'driver') {
      const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
      if (d && notifier) { notifier.forgetReachable(d.id); await notifier.refreshReachable(d.id); }
    }
    return reply.status(201).send({ ok: true });
  });

  // Notifications turned off in the app, or signing out on this device.
  app.delete('/v1/push-tokens/:token', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const { token } = z.object({ token: z.string().max(200) }).parse(req.params);
    await db.query(`DELETE FROM push_tokens WHERE token = $1 AND user_id = $2`, [token, a.userId]);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------------- trip trail
  /** Driver's path for a trip (for the rider's map after reconnecting, and for support). */
  app.get('/v1/trips/:id/path', async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = req.auth;
    if (!a) return reply.status(401).send({ error: 'unauthenticated' });
    const row = await dispatcher.trip(id);
    let allowed = !!row && a.role === 'rider' && row.customer_id === a.userId;
    if (row && a.role === 'driver') {
      const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
      allowed = !!d && row.driver_id === d.id;
    }
    if (!allowed) return reply.status(404).send({ error: 'trip_not_found' });
    const { rows } = await db.query(
      `SELECT ST_Y(point::geometry) AS lat, ST_X(point::geometry) AS lng, (extract(epoch FROM recorded_at) * 1000)::bigint AS at
         FROM trip_locations WHERE trip_id = $1 ORDER BY recorded_at LIMIT 5000`, [id]);
    // At most ~500 points on the wire; keep the last one exact.
    const step = Math.max(1, Math.ceil(rows.length / 500));
    const points = rows.filter((_, i) => i % step === 0 || i === rows.length - 1).map((r) => ({ lat: r.lat, lng: r.lng, at: Number(r.at) }));
    return { trip_id: id, points };
  });

  app.get('/v1/trips/:id', async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = req.auth;
    if (!a) return reply.status(401).send({ error: 'unauthenticated' });
    const row = await dispatcher.trip(id);
    if (row && a.role === 'rider' && row.customer_id === a.userId) return dispatcher.riderTrip(row);
    if (row && a.role === 'driver') {
      const d = (await db.query(`SELECT id FROM drivers WHERE user_id = $1`, [a.userId])).rows[0];
      if (d && row.driver_id === d.id) return toLiveTrip(row, 'driver');
    }
    return reply.status(404).send({ error: 'trip_not_found' });
  });

  // Driver moves the trip along: arrived -> in_progress (taxi) / picked_up (parcel) -> completed.
  app.post('/v1/trips/:id/status', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const driverId = me.driverId;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = StatusBody.parse(req.body);
    const row = await dispatcher.trip(id);
    if (!row || row.driver_id !== driverId) return reply.status(404).send({ error: 'trip_not_found' });
    if (!canTransition(row.service_type, row.status, body.status as TripStatus, 'driver')) {
      return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: body.status });
    }
    // Chained taxi ride: one passenger at a time, so the next ride starts after the current drop-off.
    if (row.queued) return reply.status(409).send({ error: 'finish_current_trip' });

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      if (row.service_type === 'parcel' && (body.status === 'picked_up' || body.status === 'completed')) {
        try {
          if (body.status === 'picked_up') await recordPickup(client, deps.store, id, body.photo_key);
          else await recordDelivery(client, deps.store, id, { pin: body.pin, photo_key: body.photo_key });
        } catch (e) {
          await client.query('ROLLBACK');
          if (e instanceof ProofError) return reply.status(e.status).send({ error: e.code });
          throw e;
        }
      }
      const upd = await client.query(
        `UPDATE trips SET status = $3, completed_at = CASE WHEN $3 = 'completed' THEN now() ELSE completed_at END,
                -- The ride starts when the passenger (or parcel) is aboard, in the driver's registered car (CTQ trip report).
                started_at = CASE WHEN $3 IN ('in_progress', 'picked_up') THEN COALESCE(started_at, now()) ELSE started_at END,
                vehicle_id = CASE WHEN $3 IN ('in_progress', 'picked_up') THEN COALESCE(vehicle_id, (SELECT current_vehicle_id FROM drivers WHERE id = $2)) ELSE vehicle_id END,
                -- "Arrived at pickup": stops the late clock and starts the no-show wait.
                arrived_at = CASE WHEN $3 = 'arrived' THEN now() ELSE arrived_at END
          WHERE id = $1 AND driver_id = $2 AND status = $4 RETURNING id`, [id, driverId, body.status, row.status]);
      if (!upd.rowCount) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'trip_changed' }); }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    if (body.status === 'arrived') {
      await hub.markNearby(id); // no "almost there" after "here"
      if (row.service_type === 'parcel') await hub.markArrived(driverId, id);
    }
    if (body.status === 'picked_up' || body.status === 'in_progress') await hub.markPickedUp(driverId, id);
    if (body.status === 'completed') { await hub.detachTrip(driverId, id); await hub.clearNearby(id); }
    // Taxi: the fare is the meter. Check the phone's reading against the GPS trail recorded since "start trip".
    let meter: MeterReading | null = null;
    if (body.status === 'completed' && row.service_type === 'taxi') {
      const checked = await checkTripMeter(id, body.meter ?? null, body.pauses);
      meter = checked.source === 'none' ? null : { distance_m: checked.distance_m, wait_seconds: checked.wait_seconds };
      if (checked.source === 'device_adjusted' || checked.source === 'none') app.log.warn({ trip: id, meter: checked }, 'meter reading not backed by the GPS trail');
    }
    let payment: Awaited<ReturnType<PaymentsService['settleTrip']>> | undefined;
    // Billed to a company account: no card and no cash; the final fare goes on the month's invoice.
    // Street hail (no account): cash to the driver, or the pay page (QR code) for card, Apple Pay, Google Pay.
    const streetHail = body.status === 'completed' && !!row.street_hail;
    const invoiced = !streetHail && body.status === 'completed'
      && !!(await db.query(`SELECT business_account_id FROM trips WHERE id = $1`, [id])).rows[0]?.business_account_id;
    // Cash: the driver tapped "Paid in cash", or the rider booked the ride in cash (no card to charge, whatever button ends it).
    const cash = !streetHail && !invoiced && body.status === 'completed' && row.service_type === 'taxi'
      && (body.payment?.method === 'cash' || !!row.pay_cash);
    if (streetHail && deps.payments) {
      payment = await deps.payments.settleStreetHail(id, meter, body.payment?.method === 'cash' ? { collected_cents: body.payment.collected_cents } : undefined).catch((e) => {
        app.log.error(e);
        return { status: 'settle_failed' as const };
      });
    } else if (streetHail) {
      // No payments configured (local runs): cash only.
      await db.query(`UPDATE trips SET payment_method = 'cash', charged_cents = total_cents, cash_collected_cents = $2 WHERE id = $1`, [id, body.payment?.collected_cents ?? null]);
    } else if (invoiced && deps.payments) {
      payment = await deps.payments.settleInvoice(id, meter).catch((e) => {
        app.log.error(e);
        return { status: 'settle_failed' as const };
      });
    } else if (invoiced) {
      await db.query(`UPDATE trips SET payment_method = 'invoice', charged_cents = COALESCE(charged_cents, total_cents) WHERE id = $1`, [id]);
    } else if (cash && deps.payments) {
      payment = await deps.payments.settleCash(id, meter, body.payment?.collected_cents).catch((e) => {
        app.log.error(e);
        return { status: 'settle_failed' as const };
      });
    } else if (cash) {
      await db.query(`UPDATE trips SET payment_method = 'cash', cash_collected_cents = COALESCE($2, total_cents) WHERE id = $1`, [id, body.payment?.collected_cents ?? null]);
    } else if (body.status === 'completed' && deps.payments) {
      // A failed capture never blocks the drop-off; it shows up for staff in the payment summary.
      payment = await deps.payments.settleTrip(id, meter).catch((e) => {
        app.log.error(e);
        return { status: 'settle_failed' as const };
      });
    }
    const next = (await dispatcher.trip(id))!;
    await dispatcher.publish(next);
    if (body.status === 'completed' && row.service_type === 'taxi') {
      // A ride chained behind this one is now the driver's current pickup: tell both sides.
      // Its late clock starts now (the driver couldn't leave before this drop-off).
      for (const t of await dispatcher.activeTripsFor('driver', driverId)) {
        if (t.service_type !== 'taxi' || t.status !== 'matched') continue;
        await db.query(`UPDATE trips SET transit_started_at = COALESCE(transit_started_at, now()) WHERE id = $1`, [t.id]);
        await dispatcher.publish((await dispatcher.trip(t.id))!);
      }
    }
    return payment ? { ...toLiveTrip(next, 'driver'), payment } : toLiveTrip(next, 'driver');
  });

  const CancelBody = z.object({ reason: z.string().trim().max(40).optional(), note: z.string().trim().max(500).optional() });
  const logCancel = (c: pg.PoolClient | pg.Pool, tripId: string, by: 'rider' | 'driver', driverId: string | null, status: string, reason: string, note: string | undefined, outcome: 'cancelled' | 'redispatched') =>
    c.query(`INSERT INTO trip_cancellations (trip_id, cancelled_by, driver_id, trip_status, reason, note, outcome) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tripId, by, driverId, status, reason, note || null, outcome]);

  // Rider cancels before the passenger is aboard / the parcel is collected, with a reason
  // (driver late, low rating, already left, ...; "other" needs a note). No fee in any case.
  app.post('/v1/trips/:id/cancel', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = CancelBody.safeParse(req.body ?? {});
    if (!body.success) return reply.status(400).send({ error: 'cancel_reason_invalid' });
    const bad = checkRiderCancel(body.data.reason, body.data.note);
    if (bad) return reply.status(400).send({ error: bad });
    let row: TripRow;
    for (let attempt = 0; ; attempt++) {
      const found = await dispatcher.trip(id);
      if (!found || found.customer_id !== me.userId) return reply.status(404).send({ error: 'trip_not_found' });
      row = found;
      // Already over (cancelled, or no driver found) and the app missed the news: what the rider wants is
      // done, so answer with the trip as it is instead of an error that leaves them on "Finding a driver".
      if (row.status === 'cancelled' || row.status === 'unfulfilled') {
        await deps.payments?.releaseTrip(id);
        return dispatcher.riderTrip(row);
      }
      if (!canTransition(row.service_type, row.status, 'cancelled', 'rider')) {
        return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'cancelled' });
      }
      const upd = await db.query(
        `UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'rider' WHERE id = $1 AND status = $2 RETURNING id`, [id, row.status]);
      if (upd.rowCount) break;
      // A driver accepted (or arrived) at the same moment: read the trip again and cancel that.
      if (attempt >= 3) return reply.status(409).send({ error: 'trip_changed' });
    }
    // Older app builds send no reason: kept as "not_given" so staff still see the cancel.
    await logCancel(db, id, 'rider', row.driver_id, row.status, body.data.reason || 'not_given', body.data.note, 'cancelled');
    await hub.cancelTrip(id);
    if (row.driver_id) await hub.detachTrip(row.driver_id, id);
    await hub.clearNearby(id);
    // Cancellation fees are not charged: the whole hold is released.
    await deps.payments?.releaseTrip(id);
    const next = (await dispatcher.trip(id))!;
    await dispatcher.publish(next);
    return dispatcher.riderTrip(next);
  });

  /**
   * Driver cancels before pickup, with a reason. Rider no-show (only after "arrived"), rider asked to
   * cancel and unsafe end the trip; the other reasons (vehicle problem, emergency, can't reach the
   * pickup, other) send it back to dispatch without this driver, so the rider gets someone else.
   */
  app.post('/v1/trips/:id/driver-cancel', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const driverId = me.driverId;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = CancelBody.safeParse(req.body ?? {});
    if (!body.success) return reply.status(400).send({ error: 'cancel_reason_invalid' });
    const row = await dispatcher.trip(id);
    if (!row || row.driver_id !== driverId) return reply.status(404).send({ error: 'trip_not_found' });
    if (row.status !== 'matched' && row.status !== 'arrived') {
      return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'cancelled' });
    }
    // No-show only once the market's wait after "Arrived" is over (5 min by default).
    const noShowAt = row.arrived_at ? noShowAllowedAt(new Date(row.arrived_at), pickupRules(row.pickup_rules as never)) : null;
    const bad = checkDriverCancel(row.status, body.data.reason, body.data.note, noShowAt);
    if (bad === 'no_show_too_early') return reply.status(409).send({ error: bad, no_show_at: noShowAt!.toISOString() });
    if (bad) return reply.status(400).send({ error: bad });
    const reason = body.data.reason as DriverCancelReason;
    const outcome = driverCancelOutcome(reason);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const upd = outcome === 'cancelled'
        ? await client.query(
          `UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'driver' WHERE id = $1 AND status = $2 AND driver_id = $3 RETURNING id`, [id, row.status, driverId])
        : await client.query(
          `UPDATE trips SET status = 'requested', driver_id = NULL, dispatch_charge = NULL WHERE id = $1 AND status = $2 AND driver_id = $3 RETURNING id`, [id, row.status, driverId]);
      if (!upd.rowCount) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'trip_changed' }); }
      await logCancel(client, id, 'driver', driverId, row.status, reason, body.data.note, outcome);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    await hub.detachTrip(driverId, id);
    await hub.clearNearby(id);
    const next = (await dispatcher.trip(id))!;
    if (outcome === 'cancelled') {
      await deps.payments?.releaseTrip(id);
      await dispatcher.publish(next);
    } else {
      notifier?.driverDropped(next);
      await dispatcher.publish(next);
      dispatcher.start(id, [driverId]);
    }
    // The driver's copy: the trip is over for them either way.
    return { ...toLiveTrip({ ...next, driver_id: driverId, status: 'cancelled' }, 'driver'), outcome };
  });

  /**
   * Late driver (flagged by checkDelays): the rider asks for another driver. The late driver is
   * taken off, the trip goes back to dispatch without them, and the switch is logged like a
   * cancel (rider, driver_late, redispatched). No charge.
   */
  app.post('/v1/trips/:id/new-driver', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const row = await dispatcher.trip(id);
    if (!row || row.customer_id !== me.userId) return reply.status(404).send({ error: 'trip_not_found' });
    if (row.status !== 'matched' || !row.driver_id) return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'requested' });
    if (!row.delay_level) return reply.status(409).send({ error: 'driver_not_late' });
    const old = row.driver_id;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const upd = await client.query(
        `UPDATE trips SET status = 'requested', driver_id = NULL, dispatch_charge = NULL, transit_started_at = NULL WHERE id = $1 AND status = 'matched' AND driver_id = $2 RETURNING id`, [id, old]);
      if (!upd.rowCount) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'trip_changed' }); }
      await logCancel(client, id, 'rider', old, 'matched', 'driver_late', undefined, 'redispatched');
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    await hub.detachTrip(old, id);
    await hub.clearNearby(id);
    const next = (await dispatcher.trip(id))!;
    // The late driver's copy: the rider cancelled on them.
    const theirs = { ...next, driver_id: old, status: 'cancelled' as const, cancelled_by: 'rider' as const };
    notifier?.tripStatus(theirs);
    await hub.toDriver(old, { type: 'trip', trip: toLiveTrip(theirs, 'driver') });
    await dispatcher.publish(next);
    dispatcher.start(id, [old]);
    return dispatcher.riderTrip(next);
  });

  /**
   * Late-driver check: trips whose driver accepted (or finished the ride before) longer ago than the
   * market's thresholds without tapping "Arrived" are flagged (level 1, then 2) and the rider is told,
   * once per level, with the choice of another driver or a free cancel. Safe on several instances:
   * the level only goes up once. Returns the trips flagged.
   */
  async function checkDelays(now: Date = new Date()): Promise<{ id: string; level: number }[]> {
    const { rows } = await db.query(
      `SELECT t.id, t.service_type, t.driver_id, t.transit_started_at, t.delay_level, m.pickup_rules
         FROM trips t LEFT JOIN market_settings m ON m.id = t.market_setting_id
        WHERE t.status = 'matched' AND t.transit_started_at IS NOT NULL AND t.delay_level < 2
          AND t.transit_started_at < $1::timestamptz - interval '${DELAY_MIN} minutes'`, [now]);
    const out: { id: string; level: number }[] = [];
    for (const r of rows) {
      // A courier with other stops to do first isn't late: this pickup's clock starts when it is next.
      if (r.service_type === 'parcel' && r.driver_id && (await hub.runEta(r.driver_id, r.id))?.stops_before) {
        await db.query(`UPDATE trips SET transit_started_at = $2 WHERE id = $1 AND status = 'matched'`, [r.id, now]);
        continue;
      }
      const rules = pickupRules(r.pickup_rules);
      const level = delayLevel(new Date(r.transit_started_at), now, rules);
      if (level <= r.delay_level) continue;
      const upd = await db.query(
        `UPDATE trips SET delay_level = $2, delay_flagged_at = COALESCE(delay_flagged_at, $3)
          WHERE id = $1 AND status = 'matched' AND delay_level < $2 RETURNING id`, [r.id, level, now]);
      if (!upd.rowCount) continue;
      out.push({ id: r.id, level });
      const trip = await dispatcher.trip(r.id);
      if (!trip) continue;
      notifier?.driverLate(trip, Math.round((now.getTime() - new Date(r.transit_started_at).getTime()) / 60_000));
      await dispatcher.publish(trip);
    }
    return out;
  }
  const delayTimer = setInterval(() => { checkDelays().catch((e) => app.log.error(e, 'late-driver check failed')); }, DELAY_CHECK_MS);
  delayTimer.unref();
  app.addHook('onClose', async () => clearInterval(delayTimer));

  return { hub, dispatcher, notifier, settleTrail, checkDelays };
}
