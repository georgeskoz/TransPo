import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { MAX_SEATS, dispatchAt, fitsParty, scheduleError, schedulingRules, seatsNeeded } from '@transpo/dispatch';
import { requireRole } from './auth';
import type { LiveHub } from './live/hub';
import { matchedSql, parcelLoad, type Dispatcher } from './live/dispatcher';
import type { Notifier } from './push';
import type { PaymentsService } from './payments/service';

/** How often booked rides are checked for reminders and dispatch. */
export const SCHEDULE_CHECK_MS = 30_000;

type CreateTrip = (userId: string, raw: unknown, staffBy: string | null) => Promise<{ status: number; body: Record<string, any> }>;

const uuid = z.string().uuid();
const Reason = z.string().trim().max(500).optional();
const When = z.string().datetime({ offset: true });
const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

/**
 * Rides booked for later (Mr. Kozah 2026-12-15).
 *
 *   Rider   PATCH /v1/trips/:id/schedule              { scheduled_for } change the time before dispatch starts
 *           (cancel: POST /v1/trips/:id/cancel as usual, no fee)
 *   Staff   GET   /v1/admin/scheduled                 booked rides, upcoming first (and those dispatched in the last hours)
 *           POST  /v1/admin/scheduled                 { rider_phone, pickup, dropoff, scheduled_for, ... } book for a rider (phone booking)
 *           PATCH /v1/admin/scheduled/:id             { scheduled_for, reason? } change the time
 *           POST  /v1/admin/scheduled/:id/preassign   { driver_id | null, reason? } pick the driver ahead of time (or clear)
 *           POST  /v1/admin/scheduled/:id/dispatch-now { reason? } start now instead of at the lead time
 *           (cancel: POST /v1/admin/trips/:id/cancel)
 *
 * A check every 30 s reminds the rider (`reminder_min` before) and, at `scheduled_for - lead_min`, holds the
 * card and either gives the ride to the pre-assigned driver (if they can take it then) or starts dispatch.
 * Every staff action is logged in trip_staff_actions.
 */
export function registerScheduled(app: FastifyInstance, deps: {
  db: pg.Pool; hub: LiveHub; dispatcher: Dispatcher; notifier?: Notifier; payments?: PaymentsService | null; createTrip: CreateTrip;
}) {
  const { db, hub, dispatcher, notifier } = deps;

  const log = (tripId: string, staff: string, action: 'book' | 'reschedule' | 'preassign' | 'dispatch_now', to: string | null, reason?: string) =>
    db.query(`INSERT INTO trip_staff_actions (trip_id, staff_user_id, action, to_driver_id, reason) VALUES ($1, $2, $3, $4, $5)`,
      [tripId, staff, action, to, reason || null]);

  /** A booked ride still waiting for its dispatch time, or null after replying with the error. */
  async function waiting(id: string, reply: FastifyReply, riderId?: string) {
    const row = (await db.query(
      `SELECT t.id, t.customer_id, t.status, t.scheduled_for, t.dispatched_at, m.scheduling
         FROM trips t LEFT JOIN market_settings m ON m.id = t.market_setting_id WHERE t.id = $1`, [id])).rows[0];
    if (!row || (riderId && row.customer_id !== riderId)) { reply.status(404).send({ error: 'trip_not_found' }); return null; }
    if (!row.scheduled_for || row.status !== 'requested' || row.dispatched_at) { reply.status(409).send({ error: 'not_waiting_for_dispatch', status: row.status }); return null; }
    return row;
  }

  /** Move a booked ride to another time (same window rules as booking). */
  async function reschedule(id: string, row: { scheduling: unknown }, at: Date, reply: FastifyReply) {
    const rules = schedulingRules(row.scheduling as never);
    const bad = scheduleError(at, new Date(), rules);
    if (bad) { reply.status(400).send({ error: bad, min_ahead_min: rules.min_ahead_min, max_days: rules.max_days }); return false; }
    const upd = await db.query(
      `UPDATE trips SET scheduled_for = $2, dispatch_at = $3, reminded_at = NULL WHERE id = $1 AND status = 'requested' AND dispatched_at IS NULL RETURNING id`,
      [id, at, dispatchAt(at, rules)]);
    if (!upd.rowCount) { reply.status(409).send({ error: 'trip_changed' }); return false; }
    const t = await dispatcher.trip(id);
    if (t) await dispatcher.publish(t);
    return true;
  }

  app.patch('/v1/trips/:id/schedule', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ scheduled_for: When }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'scheduled_for_invalid' });
    const row = await waiting(id, reply, me.userId);
    if (!row) return reply;
    if (!(await reschedule(id, row, new Date(body.data.scheduled_for), reply))) return reply;
    return dispatcher.riderTrip((await dispatcher.trip(id))!);
  });

  // ------------------------------------------------------------------ staff
  app.get('/v1/admin/scheduled', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const q = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.query);
    const { rows } = await db.query(
      `SELECT t.id, t.status, t.scheduled_for, t.dispatch_at, t.dispatched_at, t.reminded_at, t.requested_at, t.passengers,
              t.pickup_address, t.dropoff_address, t.total_cents, t.customer_id AS rider_id, ru.full_name AS rider_name, ru.phone_e164 AS rider_phone,
              t.driver_id, du.full_name AS driver_name, t.preassigned_driver_id, pu.full_name AS preassigned_driver_name,
              coalesce(bu.full_name, bu.email) AS booked_by_name, j.code AS market
         FROM trips t
         JOIN users ru ON ru.id = t.customer_id
         JOIN jurisdictions j ON j.id = t.jurisdiction_id
         LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users du ON du.id = d.user_id
         LEFT JOIN drivers pd ON pd.id = t.preassigned_driver_id LEFT JOIN users pu ON pu.id = pd.user_id
         LEFT JOIN users bu ON bu.id = t.booked_by
        WHERE t.scheduled_for IS NOT NULL
          AND t.scheduled_for < now() + make_interval(days => $1)
          AND (t.scheduled_for > now() - interval '6 hours' OR (t.status = 'requested' AND t.dispatched_at IS NULL))
        ORDER BY t.scheduled_for LIMIT 500`, [q.days]);
    return { trips: rows };
  });

  const BookBody = z.object({
    rider_phone: z.string().trim().regex(/^\+?[0-9 ()-]{10,20}$/),
    pickup: point, dropoff: point,
    pickup_address: z.string().max(300).optional(), dropoff_address: z.string().max(300).optional(),
    scheduled_for: When,
    passengers: z.number().int().min(1).max(MAX_SEATS).optional(),
    reason: Reason,
  });
  app.post('/v1/admin/scheduled', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const body = BookBody.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'booking_invalid' });
    const digits = body.data.rider_phone.replace(/[^0-9]/g, '');
    const phone = digits.length === 10 ? `+1${digits}` : `+${digits}`;
    const rider = (await db.query(`SELECT id FROM users WHERE phone_e164 = $1 AND disabled_at IS NULL`, [phone])).rows[0];
    if (!rider) return reply.status(404).send({ error: 'rider_not_found' });
    const { reason, rider_phone: _p, ...trip } = body.data;
    const r = await deps.createTrip(rider.id, { service_type: 'taxi', operator_type: 'taxi', conditions: [], ...trip }, me.userId);
    if (r.status === 201) await log(r.body.id, me.userId, 'book', null, reason);
    return reply.status(r.status).send(r.body);
  });

  app.patch('/v1/admin/scheduled/:id', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ scheduled_for: When, reason: Reason }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'scheduled_for_invalid' });
    const row = await waiting(id, reply);
    if (!row) return reply;
    if (!(await reschedule(id, row, new Date(body.data.scheduled_for), reply))) return reply;
    await log(id, me.userId, 'reschedule', null, body.data.reason);
    return { trip_id: id, scheduled_for: body.data.scheduled_for };
  });

  app.post('/v1/admin/scheduled/:id/preassign', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ driver_id: uuid.nullable(), reason: Reason }).safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'driver_invalid' });
    const row = await waiting(id, reply);
    if (!row) return reply;
    const driverId = body.data.driver_id;
    if (driverId) {
      // Checked again at dispatch time (online, free, permit); here: an approved taxi driver whose vehicle fits the party.
      const d = (await db.query(
        `SELECT d.taxi_approved, d.status, d.passenger_seats, t.passengers FROM drivers d, trips t WHERE d.id = $1 AND t.id = $2 AND d.deleted_at IS NULL`,
        [driverId, id])).rows[0];
      if (!d || d.status !== 'approved' || !d.taxi_approved) return reply.status(409).send({ error: 'driver_not_available' });
      if (!fitsParty(d.passenger_seats, seatsNeeded(d.passengers))) return reply.status(409).send({ error: 'driver_too_few_seats' });
    }
    await db.query(`UPDATE trips SET preassigned_driver_id = $2 WHERE id = $1`, [id, driverId]);
    await log(id, me.userId, 'preassign', driverId, body.data.reason);
    if (driverId) {
      const t = (await db.query(`SELECT id, service_type, customer_id, pickup_address, scheduled_for FROM trips WHERE id = $1`, [id])).rows[0];
      notifier?.scheduled('driver', { ...t, driver_id: driverId }, new Date(t.scheduled_for));
    }
    return { trip_id: id, preassigned_driver_id: driverId };
  });

  app.post('/v1/admin/scheduled/:id/dispatch-now', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ reason: Reason }).parse(req.body ?? {});
    const row = await waiting(id, reply);
    if (!row) return reply;
    await log(id, me.userId, 'dispatch_now', null, body.reason);
    const out = await start(id);
    const t = await dispatcher.trip(id);
    return { trip_id: id, result: out, status: t?.status, driver_id: t?.driver_id ?? null };
  });

  // ------------------------------------------------------------------ the clock
  /**
   * Dispatch time for one booked ride: hold the card (if the rider has one; staff phone bookings may
   * pay in the car), then the pre-assigned driver if they can take it now, otherwise normal dispatch.
   */
  async function start(id: string): Promise<'preassigned' | 'dispatching' | 'hold_failed' | 'already_started'> {
    const claimed = (await db.query(
      `UPDATE trips SET dispatched_at = now() WHERE id = $1 AND status = 'requested' AND dispatched_at IS NULL
        RETURNING id, customer_id, service_type, preassigned_driver_id, booked_by, scheduled_for, pickup_address, business_account_id, payment_method`, [id])).rows[0];
    if (!claimed) return 'already_started';
    // Billed to a company account, or paid to the driver in cash: no card hold.
    if (deps.payments && !claimed.business_account_id && claimed.payment_method !== 'cash') {
      const card = await deps.payments.defaultCard(claimed.customer_id, deps.payments.accountFor(claimed.service_type)).catch(() => null);
      if (!card && !claimed.booked_by) return failHold(claimed);
      if (card) {
        const pay = await deps.payments.authorizeTrip(id, card).catch(() => ({ status: 'failed' as const }));
        if (pay.status === 'failed' || pay.status === 'requires_action') return failHold(claimed);
      }
    }
    const row = await dispatcher.trip(id);
    if (!row || row.status !== 'requested') return 'already_started';
    const pre = claimed.preassigned_driver_id as string | null;
    if (pre && !(await dispatcher.qualifies(row, pre))) {
      const upd = await db.query(
        `UPDATE trips SET driver_id = $2, status = 'matched', ${matchedSql(false)} WHERE id = $1 AND status = 'requested' RETURNING id`, [id, pre]);
      if (upd.rowCount) {
        await dispatcher.applyDispatchCharge(row, await hub.location(pre));
        await hub.attachTrip(pre, {
          id, customer_id: row.customer_id, service_type: row.service_type, status: 'matched',
          pickup: { lat: row.pickup_lat, lng: row.pickup_lng }, dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng }, ...parcelLoad(row),
        });
        await dispatcher.publish((await dispatcher.trip(id))!);
        notifier?.scheduled('driver', { ...claimed, driver_id: pre }, new Date(claimed.scheduled_for));
        return 'preassigned';
      }
    }
    // Pre-assigned driver offline or busy, or none: offered like any ride (they are still offered it if nearby).
    dispatcher.start(id);
    return 'dispatching';
  }

  async function failHold(t: { id: string; customer_id: string; service_type: 'taxi' | 'parcel'; scheduled_for: Date }) {
    await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE id = $1 AND status = 'requested'`, [t.id]);
    await deps.payments?.releaseTrip(t.id).catch(() => undefined);
    notifier?.scheduled('hold_failed', { ...t, driver_id: null }, new Date(t.scheduled_for));
    const row = await dispatcher.trip(t.id);
    if (row) await dispatcher.publish(row);
    return 'hold_failed' as const;
  }

  /** Reminders and dispatch for booked rides that are due. Returns what it did (tests). */
  async function checkScheduled(now: Date = new Date()) {
    const reminded: string[] = [];
    const remind = (await db.query(
      `SELECT t.id, t.customer_id, t.service_type, t.scheduled_for, t.pickup_address, m.scheduling
         FROM trips t LEFT JOIN market_settings m ON m.id = t.market_setting_id
        WHERE t.status = 'requested' AND t.scheduled_for IS NOT NULL AND t.dispatched_at IS NULL AND t.reminded_at IS NULL
          AND t.scheduled_for > $1::timestamptz AND t.scheduled_for < $1::timestamptz + interval '1 day'`, [now])).rows;
    for (const t of remind) {
      const rules = schedulingRules(t.scheduling);
      if (new Date(t.scheduled_for).getTime() - now.getTime() > rules.reminder_min * 60_000) continue;
      const upd = await db.query(`UPDATE trips SET reminded_at = $2 WHERE id = $1 AND reminded_at IS NULL RETURNING id`, [t.id, now]);
      if (!upd.rowCount) continue;
      reminded.push(t.id);
      notifier?.scheduled('reminder', { ...t, driver_id: null }, new Date(t.scheduled_for));
    }
    const due = (await db.query(
      `SELECT id FROM trips WHERE status = 'requested' AND scheduled_for IS NOT NULL AND dispatched_at IS NULL AND dispatch_at <= $1 ORDER BY dispatch_at LIMIT 50`, [now])).rows;
    const started: { id: string; result: string }[] = [];
    for (const t of due) started.push({ id: t.id, result: await start(t.id) });
    return { reminded, started };
  }
  const timer = setInterval(() => { checkScheduled().catch((e) => app.log.error(e, 'booked-ride check failed')); }, SCHEDULE_CHECK_MS);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  return { checkScheduled };
}
