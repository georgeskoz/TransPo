import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import type pg from 'pg';
import { z } from 'zod';
import { canTransition, type TripStatus } from '@transpo/dispatch';
import type { Repo } from '../repo';
import { LiveHub } from './hub';
import { Dispatcher, toLiveTrip, type DispatcherOptions } from './dispatcher';
import { ClientMessage, type ServerMessage } from './protocol';

export interface LiveOptions extends DispatcherOptions { staleAfterMs?: number }

/**
 * Who is on the other end of a socket or request.
 * TODO(auth): browsers cannot set headers on a websocket, so the socket takes `driver_id` /
 * `user_id` query parameters for now. Swap both for the session token once sign-in lands.
 */
export function liveIdentity(req: FastifyRequest): { role: 'driver' | 'rider'; id: string } | null {
  const q = req.query as Record<string, string | undefined>;
  const driver = q.driver_id ?? (req.headers['x-driver-id'] as string | undefined);
  const user = q.user_id ?? (req.headers['x-user-id'] as string | undefined);
  if (q.role === 'driver' && driver) return { role: 'driver', id: driver };
  if (q.role === 'rider' && user) return { role: 'rider', id: user };
  return null;
}

const uuid = z.string().uuid();
const StatusBody = z.object({
  status: z.enum(['arrived', 'in_progress', 'picked_up', 'completed']),
  /** Parcels: the recipient's delivery PIN, required to complete. */
  pin: z.string().regex(/^\d{4}$/).optional(),
});
const LocationBody = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/** Live dispatch: websocket feed, driver location, offers, and trip status changes. */
export function registerLive(app: FastifyInstance, deps: { db: pg.Pool; repo: Repo; options?: LiveOptions }) {
  const hub = new LiveHub({ staleAfterMs: deps.options?.staleAfterMs });
  const dispatcher = new Dispatcher(deps.db, deps.repo, hub, deps.options);
  const { db } = deps;


  /** Driver location from any channel: moves them in the matching index and updates their riders. */
  function onLocation(driverId: string, lat: number, lng: number) {
    for (const t of hub.updateLocation(driverId, lat, lng)) {
      const target = t.picked_up ? t.dropoff : t.pickup;
      hub.toRider(t.customer_id, { type: 'driver_location', trip_id: t.trip_id, lat, lng, eta_sec: hub.etaTo(driverId, target) });
    }
  }

  app.register(async (scope) => {
  await scope.register(websocket);
  scope.get('/v1/live', { websocket: true }, async (socket, req) => {
    const who = liveIdentity(req);
    if (!who || !uuid.safeParse(who.id).success) {
      socket.send(JSON.stringify({ type: 'error', error: 'unauthenticated' } satisfies ServerMessage));
      socket.close(4401, 'unauthenticated');
      return;
    }
    // Attach handlers before any await so early frames are not lost.
    const queue: string[] = [];
    let ready = false;
    const handle = (raw: string) => {
      if (who.role !== 'driver') return;
      let msg: ClientMessage;
      try { msg = ClientMessage.parse(JSON.parse(raw)); } catch {
        socket.send(JSON.stringify({ type: 'error', error: 'bad_message' } satisfies ServerMessage));
        return;
      }
      if (msg.type === 'ping') socket.send(JSON.stringify({ type: 'pong' } satisfies ServerMessage));
      else if (msg.type === 'location') onLocation(who.id, msg.lat, msg.lng);
      else if (msg.type === 'offer_response' && !hub.broker.respond(who.id, msg.trip_id, msg.accept)) {
        socket.send(JSON.stringify({ type: 'offer_withdrawn', trip_id: msg.trip_id, reason: 'timeout' } satisfies ServerMessage));
      }
    };
    socket.on('message', (data) => {
      const raw = data.toString();
      if (ready) handle(raw); else queue.push(raw);
    });
    socket.on('close', () => hub.removeSocket(who.role, who.id, socket));

    if (who.role === 'driver') {
      const profile = await dispatcher.refreshDriver(who.id);
      if (!profile) {
        socket.send(JSON.stringify({ type: 'error', error: 'driver_not_approved' } satisfies ServerMessage));
        socket.close(4403, 'driver_not_approved');
        return;
      }
      // Restore trips after an API restart.
      const active = await dispatcher.activeTripsFor('driver', who.id);
      hub.resetTrips(who.id);
      for (const r of active) {
        hub.attachTrip(who.id, {
          id: r.id, customer_id: r.customer_id, service_type: r.service_type, status: r.status,
          pickup: { lat: r.pickup_lat, lng: r.pickup_lng }, dropoff: { lat: r.dropoff_lat, lng: r.dropoff_lng }, parcel_size: r.parcel_size,
        });
      }
      hub.addSocket('driver', who.id, socket);
      socket.send(JSON.stringify({ type: 'hello', role: 'driver', trips: active.map((r) => toLiveTrip(r, 'driver')) } satisfies ServerMessage));
    } else {
      hub.addSocket('rider', who.id, socket);
      const active = await dispatcher.activeTripsFor('rider', who.id);
      socket.send(JSON.stringify({ type: 'hello', role: 'rider', trips: active.map((r) => toLiveTrip(r, 'rider', hub)) } satisfies ServerMessage));
    }
    ready = true;
    queue.splice(0).forEach(handle);
  });
  });

  // Background location (the app may be suspended with the socket closed).
  // TODO(auth): x-driver-id stands in for the authenticated driver.
  app.post('/v1/drivers/me/location', async (req, reply) => {
    const id = req.headers['x-driver-id'];
    if (typeof id !== 'string' || !uuid.safeParse(id).success) return reply.status(401).send({ error: 'unauthenticated' });
    const { lat, lng } = LocationBody.parse(req.body);
    if (!hub.profile(id) && !(await dispatcher.refreshDriver(id))) return reply.status(403).send({ error: 'driver_not_approved' });
    onLocation(id, lat, lng);
    return { ok: true };
  });

  app.get('/v1/trips/:id', async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const row = await dispatcher.trip(id);
    const user = req.headers['x-user-id'];
    const driver = req.headers['x-driver-id'];
    if (row && user && row.customer_id === user) return toLiveTrip(row, 'rider', hub);
    if (row && driver && row.driver_id === driver) return toLiveTrip(row, 'driver');
    return reply.status(404).send({ error: 'trip_not_found' });
  });

  // Driver moves the trip along: arrived -> in_progress (taxi) / picked_up (parcel) -> completed.
  app.post('/v1/trips/:id/status', async (req, reply) => {
    const driverId = req.headers['x-driver-id'];
    if (typeof driverId !== 'string') return reply.status(401).send({ error: 'unauthenticated' });
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = StatusBody.parse(req.body);
    const row = await dispatcher.trip(id);
    if (!row || row.driver_id !== driverId) return reply.status(404).send({ error: 'trip_not_found' });
    if (!canTransition(row.service_type, row.status, body.status as TripStatus, 'driver')) {
      return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: body.status });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      if (row.service_type === 'parcel' && body.status === 'completed') {
        if (!body.pin) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'delivery_pin_required' }); }
        const ok = await client.query(
          `UPDATE parcels SET delivered_at = now() WHERE trip_id = $1 AND otp_hash = crypt($2, otp_hash) RETURNING id`, [id, body.pin]);
        if (!ok.rowCount) { await client.query('ROLLBACK'); return reply.status(422).send({ error: 'wrong_delivery_pin' }); }
      }
      const upd = await client.query(
        `UPDATE trips SET status = $3, completed_at = CASE WHEN $3 = 'completed' THEN now() ELSE completed_at END
          WHERE id = $1 AND driver_id = $2 AND status = $4 RETURNING id`, [id, driverId, body.status, row.status]);
      if (!upd.rowCount) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'trip_changed' }); }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    if (body.status === 'picked_up' || body.status === 'in_progress') hub.markPickedUp(driverId, id);
    if (body.status === 'completed') hub.detachTrip(driverId, id);
    const next = (await dispatcher.trip(id))!;
    dispatcher.publish(next);
    return toLiveTrip(next, 'driver');
  });

  // Rider cancels before the passenger is aboard / the parcel is collected.
  app.post('/v1/trips/:id/cancel', async (req, reply) => {
    const userId = req.headers['x-user-id'];
    if (typeof userId !== 'string') return reply.status(401).send({ error: 'unauthenticated' });
    const { id } = z.object({ id: uuid }).parse(req.params);
    const row = await dispatcher.trip(id);
    if (!row || row.customer_id !== userId) return reply.status(404).send({ error: 'trip_not_found' });
    if (!canTransition(row.service_type, row.status, 'cancelled', 'rider')) {
      return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'cancelled' });
    }
    const upd = await db.query(
      `UPDATE trips SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status = $2 RETURNING id`, [id, row.status]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    hub.broker.cancelTrip(id);
    if (row.driver_id) hub.detachTrip(row.driver_id, id);
    const next = (await dispatcher.trip(id))!;
    dispatcher.publish(next);
    return toLiveTrip(next, 'rider', hub);
  });

  return { hub, dispatcher };
}
