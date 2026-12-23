import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { canTransition, haversineM, type TripStatus } from '@transpo/dispatch';
import { requireRole } from './auth';
import type { LiveHub } from './live/hub';
import { matchedSql, parcelLoad, toLiveTrip, type Dispatcher, type TripRow } from './live/dispatcher';
import type { PaymentsService } from './payments/service';

/**
 * Manual dispatch for staff (behind the /v1/admin/ staff check). Automatic dispatch stays the norm;
 * these are for when it needs a hand:
 *   GET  /v1/admin/trips/:id/candidates   drivers online who could take the trip, nearest first
 *   POST /v1/admin/trips/:id/assign       { driver_id, reason? } give the trip to that driver (call them first)
 *   POST /v1/admin/trips/:id/redispatch   { reason? } drop the current driver and search again without them
 *   POST /v1/admin/trips/:id/cancel       { reason } cancel for the rider; the card hold is released
 * Each action is logged in trip_staff_actions and shown in the trip's detail.
 */
const BEFORE_PICKUP: TripStatus[] = ['requested', 'matched', 'arrived'];
const uuid = z.string().uuid();
const Reason = z.string().trim().max(500).optional();

export function registerAdminDispatch(app: FastifyInstance, deps: { db: pg.Pool; hub: LiveHub; dispatcher: Dispatcher; payments?: PaymentsService | null }) {
  const { db, hub, dispatcher } = deps;

  const log = (tripId: string, staff: string, action: 'assign' | 'redispatch' | 'cancel', from: string | null, to: string | null, reason?: string) =>
    db.query(`INSERT INTO trip_staff_actions (trip_id, staff_user_id, action, from_driver_id, to_driver_id, reason) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tripId, staff, action, from, to, reason || null]);

  /** The driver who had the trip: free them and tell their app the trip is gone. */
  async function release(row: TripRow) {
    if (!row.driver_id) return;
    await hub.detachTrip(row.driver_id, row.id);
    await hub.clearNearby(row.id);
    await hub.toDriver(row.driver_id, { type: 'trip', trip: toLiveTrip({ ...row, status: 'cancelled' }, 'driver') });
  }

  async function load(id: string, reply: import('fastify').FastifyReply) {
    const row = await dispatcher.trip(id);
    if (!row) { reply.status(404).send({ error: 'trip_not_found' }); return null; }
    if (!BEFORE_PICKUP.includes(row.status as TripStatus)) { reply.status(409).send({ error: 'trip_not_dispatchable', status: row.status }); return null; }
    return row;
  }

  app.get('/v1/admin/trips/:id/candidates', async (req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const row = await dispatcher.trip(id);
    if (!row) return reply.status(404).send({ error: 'trip_not_found' });
    const { rows } = await db.query(
      `SELECT d.id, d.fleet_number, u.full_name, u.phone_e164 AS phone, d.active_mode, d.vehicle_type
         FROM drivers d JOIN users u ON u.id = d.user_id
        WHERE d.status = 'approved' AND d.active_mode <> 'offline' AND d.deleted_at IS NULL AND u.disabled_at IS NULL
          AND d.id IS DISTINCT FROM $1 LIMIT 300`, [row.driver_id]);
    const pickup = { lat: row.pickup_lat, lng: row.pickup_lng };
    const out = await Promise.all(rows.map(async (d) => {
      const [why, at] = await Promise.all([dispatcher.qualifies(row, d.id), hub.location(d.id)]);
      return { id: d.id, fleet_number: d.fleet_number, full_name: d.full_name, phone: d.phone, mode: d.active_mode, vehicle_type: d.vehicle_type, distance_m: at ? Math.round(haversineM(at, pickup)) : null, blocked: why };
    }));
    out.sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity));
    return { trip_id: id, drivers: out };
  });

  app.post('/v1/admin/trips/:id/assign', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ driver_id: uuid, reason: Reason }).parse(req.body);
    const row = await load(id, reply);
    if (!row) return reply;
    if (row.driver_id === body.driver_id) return reply.status(409).send({ error: 'trip_changed' });
    const why = await dispatcher.qualifies(row, body.driver_id);
    if (why) return reply.status(409).send({ error: why });
    const upd = await db.query(
      `UPDATE trips SET driver_id = $2, status = 'matched', ${matchedSql(false)} WHERE id = $1 AND status = $3 AND driver_id IS NOT DISTINCT FROM $4 RETURNING id`,
      [id, body.driver_id, row.status, row.driver_id]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    await hub.cancelTrip(id); // withdraw offers still out
    await release(row);
    await dispatcher.applyDispatchCharge(row, await hub.location(body.driver_id));
    await hub.attachTrip(body.driver_id, {
      id, customer_id: row.customer_id, service_type: row.service_type, status: 'matched',
      pickup: { lat: row.pickup_lat, lng: row.pickup_lng }, dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng }, ...parcelLoad(row),
    });
    await log(id, me.userId, 'assign', row.driver_id, body.driver_id, body.reason);
    const next = (await dispatcher.trip(id))!;
    await dispatcher.publish(next);
    return { trip_id: id, status: next.status, driver_id: next.driver_id };
  });

  app.post('/v1/admin/trips/:id/redispatch', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ reason: Reason }).parse(req.body ?? {});
    const row = await load(id, reply);
    if (!row) return reply;
    if (row.status === 'requested' && (await dispatcher.isRunning(id))) return reply.status(409).send({ error: 'dispatch_running' });
    if (row.status !== 'requested') {
      const upd = await db.query(
        `UPDATE trips SET driver_id = NULL, status = 'requested', dispatch_charge = NULL WHERE id = $1 AND status = $2 AND driver_id IS NOT DISTINCT FROM $3 RETURNING id`, [id, row.status, row.driver_id]);
      if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
      await release(row);
    }
    await log(id, me.userId, 'redispatch', row.driver_id, null, body.reason);
    const next = (await dispatcher.trip(id))!;
    await dispatcher.publish(next);
    dispatcher.start(id, row.driver_id ? [row.driver_id] : []);
    return { trip_id: id, status: next.status, driver_id: null };
  });

  app.post('/v1/admin/trips/:id/cancel', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(req.body ?? {});
    if (!body.success) return reply.status(400).send({ error: 'reason_required' });
    const row = await load(id, reply);
    if (!row) return reply;
    if (!canTransition(row.service_type, row.status as TripStatus, 'cancelled', 'rider')) return reply.status(409).send({ error: 'invalid_transition', from: row.status, to: 'cancelled' });
    const upd = await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'staff' WHERE id = $1 AND status = $2 RETURNING id`, [id, row.status]);
    if (!upd.rowCount) return reply.status(409).send({ error: 'trip_changed' });
    await hub.cancelTrip(id);
    if (row.driver_id) await hub.detachTrip(row.driver_id, id);
    await hub.clearNearby(id);
    await deps.payments?.releaseTrip(id);
    await log(id, me.userId, 'cancel', row.driver_id, null, body.data.reason);
    const next = (await dispatcher.trip(id))!;
    await dispatcher.publish(next);
    return { trip_id: id, status: next.status, driver_id: next.driver_id };
  });
}
