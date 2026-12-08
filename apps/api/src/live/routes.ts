import type { FastifyInstance, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import type pg from 'pg';
import { z } from 'zod';
import { canTransition, type TripStatus } from '@transpo/dispatch';
import type { Repo } from '../repo';
import { LiveHub } from './hub';
import { Dispatcher, toLiveTrip, type DispatcherOptions } from './dispatcher';
import { ClientMessage, type ServerMessage } from './protocol';
import { requireDriver, requireRole } from '../auth';
import type { PaymentsService } from '../payments/service';

export interface LiveOptions extends DispatcherOptions { staleAfterMs?: number }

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
  /** Parcels: the recipient's delivery PIN, required to complete. */
  pin: z.string().regex(/^\d{4}$/).optional(),
  /** Taxi: the meter reading at drop-off. The rider pays this if it is below the upfront price. */
  meter: z.object({ distance_m: z.number().int().min(0).max(1_000_000), wait_seconds: z.number().int().min(0).max(86_400) }).optional(),
});
const LocationBody = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/** Live dispatch: websocket feed, driver location, offers, and trip status changes. */
export function registerLive(app: FastifyInstance, deps: { db: pg.Pool; repo: Repo; options?: LiveOptions; payments?: PaymentsService | null }) {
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
      if (msg.type === 'ping') { socket.send(JSON.stringify({ type: 'pong' } satisfies ServerMessage)); return; }
      if (who.role !== 'driver') return; // riders only listen
      const driverId = who.id;
      if (msg.type === 'location') onLocation(driverId, msg.lat, msg.lng);
      else if (msg.type === 'offer_response' && !hub.broker.respond(driverId, msg.trip_id, msg.accept)) {
        socket.send(JSON.stringify({ type: 'offer_withdrawn', trip_id: msg.trip_id, reason: 'timeout' } satisfies ServerMessage));
      }
    };
    socket.on('message', (data: { toString(): string }) => {
      const raw = data.toString();
      if (ready) handle(raw); else queue.push(raw);
    });
    socket.on('close', () => { gone = true; if (who) hub.removeSocket(who.role, who.id, socket); });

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
      hub.resetTrips(who.id);
      for (const r of active) {
        hub.attachTrip(who.id, {
          id: r.id, customer_id: r.customer_id, service_type: r.service_type, status: r.status,
          pickup: { lat: r.pickup_lat, lng: r.pickup_lng }, dropoff: { lat: r.dropoff_lat, lng: r.dropoff_lng }, parcel_size: r.parcel_size,
        });
      }
      if (gone) return;
      hub.addSocket('driver', who.id, socket);
      socket.send(JSON.stringify({ type: 'hello', role: 'driver', trips: active.map((r) => toLiveTrip(r, 'driver')) } satisfies ServerMessage));
    } else {
      if (gone) return;
      hub.addSocket('rider', who.id, socket);
      const active = await dispatcher.activeTripsFor('rider', who.id);
      socket.send(JSON.stringify({ type: 'hello', role: 'rider', trips: active.map((r) => toLiveTrip(r, 'rider', hub)) } satisfies ServerMessage));
    }
    ready = true;
    queue.splice(0).forEach(handle);
  });
  });

  // Background location (the app may be suspended with the socket closed).
  app.post('/v1/drivers/me/location', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const id = me.driverId;
    const { lat, lng } = LocationBody.parse(req.body);
    if (!hub.profile(id) && !(await dispatcher.refreshDriver(id))) return reply.status(403).send({ error: 'driver_not_approved' });
    onLocation(id, lat, lng);
    return { ok: true };
  });

  app.get('/v1/trips/:id', async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = req.auth;
    if (!a) return reply.status(401).send({ error: 'unauthenticated' });
    const row = await dispatcher.trip(id);
    if (row && a.role === 'rider' && row.customer_id === a.userId) return toLiveTrip(row, 'rider', hub);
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
    let payment: Awaited<ReturnType<PaymentsService['settleTrip']>> | undefined;
    if (body.status === 'completed' && deps.payments) {
      // A failed capture never blocks the drop-off; it shows up for staff in the payment summary.
      payment = await deps.payments.settleTrip(id, body.meter ?? null).catch((e) => {
        app.log.error(e);
        return { status: 'settle_failed' as const };
      });
    }
    const next = (await dispatcher.trip(id))!;
    dispatcher.publish(next);
    return payment ? { ...toLiveTrip(next, 'driver'), payment } : toLiveTrip(next, 'driver');
  });

  // Rider cancels before the passenger is aboard / the parcel is collected.
  app.post('/v1/trips/:id/cancel', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const row = await dispatcher.trip(id);
    if (!row || row.customer_id !== me.userId) return reply.status(404).send({ error: 'trip_not_found' });
    if (!canTransition(row.service_type, row.status, 'cancelled', 'rider')) {
      return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'cancelled' });
    }
    const upd = await db.query(
      `UPDATE trips SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status = $2 RETURNING id`, [id, row.status]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    hub.broker.cancelTrip(id);
    if (row.driver_id) hub.detachTrip(row.driver_id, id);
    // Cancellation fees are not charged yet: the whole hold is released.
    await deps.payments?.releaseTrip(id);
    const next = (await dispatcher.trip(id))!;
    dispatcher.publish(next);
    return toLiveTrip(next, 'rider', hub);
  });

  return { hub, dispatcher };
}
