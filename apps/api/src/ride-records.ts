import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, requireDriver, requireRole } from './auth';
import { RATING_DAYS } from './ratings';

/**
 * Ride records and reports (Mr. Kozah 2026-12-21):
 *   GET   /v1/me/trips                    rider: their past rides and deliveries, with the driver, car, fare and report
 *   GET   /v1/drivers/me/missed-offers    driver: offers of the last 30 days they let go or declined
 *   POST  /v1/trips/:id/report            rider reports the driver, or driver the customer, of their own trip
 *   GET   /v1/admin/trip-reports          staff: reports to follow up
 *   PATCH /v1/admin/trip-reports/:id      staff: status and internal note
 * The driver's own past rides are GET /v1/drivers/me/trips (payments/routes.ts).
 * A report goes to staff only: the other person is never told, and nobody is blocked automatically.
 */
export const REPORT_CATEGORIES = {
  rider: ['behaviour', 'safety', 'fare', 'lost_item', 'other'],
  driver: ['behaviour', 'safety', 'fare', 'damage', 'other'],
} as const;
export const REPORT_DAYS = 60;
export const MAX_REPORTS_PER_TRIP = 5;
export const MISSED_DAYS = 30;

const Id = z.object({ id: z.string().uuid() });
const Page = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), before: z.string().datetime({ offset: true }).optional() });
const ReportBody = z.object({ category: z.string().max(40), message: z.string().trim().max(1000).optional() });
const ReportPatch = z.object({ status: z.enum(['open', 'in_review', 'resolved']).optional(), note: z.string().trim().max(2000).nullable().optional() });

/** SQL expression (jsonb or null): the latest report one side made on trip `t`. */
export const lastReportSql = (by: 'rider' | 'driver') =>
  `(SELECT jsonb_build_object('category', x.category, 'status', x.status, 'created_at', x.created_at)
      FROM trip_reports x WHERE x.trip_id = t.id AND x.reported_by = '${by}' ORDER BY x.created_at DESC LIMIT 1)`;
/** SQL: a person as the other side sees them, first name and last initial ("Marc T."). */
export const shortNameSql = (fullName: string) =>
  `(SELECT CASE WHEN array_length(p, 1) > 1 THEN p[1] || ' ' || upper(left(p[array_length(p, 1)], 1)) || '.' ELSE nullif(p[1], '') END
      FROM (SELECT regexp_split_to_array(btrim(${fullName}), '\\s+') AS p) n)`;

export function registerRideRecords(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;

  app.get('/v1/me/trips', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { limit, before } = Page.parse(req.query);
    const { rows } = await db.query(
      `SELECT * FROM (
         SELECT t.id, t.service_type, t.status, t.cancelled_by, COALESCE(t.completed_at, t.cancelled_at, t.requested_at) AS ended_at,
                t.pickup_address, t.dropoff_address, t.distance_m, t.payment_method, t.tip_cents,
                -- What was charged; the agreed or metered total for a finished ride paid outside the app.
                CASE WHEN t.status = 'completed' THEN COALESCE(t.charged_cents, t.total_cents) ELSE t.charged_cents END AS fare_cents,
                CASE WHEN t.driver_id IS NOT NULL THEN jsonb_build_object(
                  'name', ${shortNameSql('du.full_name')}, 'number', d.fleet_number,
                  'vehicle', CASE WHEN v.id IS NOT NULL THEN jsonb_build_object('make', v.make, 'model', v.model, 'colour', v.colour, 'plate', v.plate) END) END AS driver,
                (SELECT stars FROM trip_ratings r WHERE r.trip_id = t.id) AS my_stars,
                -- Same rule as POST /v1/trips/:id/rating.
                (t.status = 'completed' AND t.driver_id IS NOT NULL AND t.completed_at > now() - interval '${RATING_DAYS} days'
                  AND NOT EXISTS (SELECT 1 FROM trip_ratings r WHERE r.trip_id = t.id)) AS can_rate,
                ${lastReportSql('rider')} AS report
           FROM trips t LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users du ON du.id = d.user_id
           LEFT JOIN vehicles v ON v.id = COALESCE(t.vehicle_id, d.current_vehicle_id)
          WHERE t.customer_id = $1 AND t.status IN ('completed', 'cancelled', 'unfulfilled')) z
        WHERE $3::timestamptz IS NULL OR ended_at < $3
        ORDER BY ended_at DESC LIMIT $2`, [me.userId, limit, before ?? null]);
    return { trips: rows };
  });

  app.get('/v1/drivers/me/missed-offers', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return { days: MISSED_DAYS, offers: await missedOffers(db, me.driverId, 50) };
  });

  app.post('/v1/trips/:id/report', async (req, reply) => {
    const me = requireAuth(req, reply);
    if (!me) return reply;
    if (me.role !== 'rider' && me.role !== 'driver') return reply.status(403).send({ error: 'wrong_app', detail: 'This needs a rider or driver sign-in.' });
    const { id } = Id.parse(req.params);
    const b = ReportBody.safeParse(req.body ?? {});
    if (!b.success || !(REPORT_CATEGORIES[me.role] as readonly string[]).includes(b.data.category)) return reply.status(400).send({ error: 'invalid_report' });
    const message = b.data.message || null;
    if (b.data.category === 'other' && !message) return reply.status(400).send({ error: 'report_message_required' });

    const t = (await db.query(
      `SELECT t.driver_id, COALESCE(t.completed_at, t.cancelled_at, now()) AS ended_at,
              (SELECT count(*)::int FROM trip_reports r WHERE r.trip_id = t.id AND r.reported_by = $3) AS reports
         FROM trips t LEFT JOIN drivers d ON d.id = t.driver_id
        WHERE t.id = $1 AND ${me.role === 'rider' ? 't.customer_id' : 'd.user_id'} = $2`, [id, me.userId, me.role])).rows[0];
    if (!t) return reply.status(404).send({ error: 'trip_not_found' });
    if (!t.driver_id) return reply.status(409).send({ error: 'report_no_driver' });
    if (Date.now() - new Date(t.ended_at).getTime() > REPORT_DAYS * 86_400_000) return reply.status(409).send({ error: 'report_too_late' });
    if (t.reports >= MAX_REPORTS_PER_TRIP) return reply.status(409).send({ error: 'report_limit' });
    const row = (await db.query(
      `INSERT INTO trip_reports (trip_id, reported_by, reporter_id, driver_id, category, message) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, category, status, created_at`, [id, me.role, me.userId, t.driver_id, b.data.category, message])).rows[0];
    req.log.info({ trip: id, report: row.id, by: me.role, category: row.category }, 'ride reported');
    return reply.status(201).send(row);
  });

  // ---------------------------------------------------------------- staff
  /** ?status=active (default: open and in review, safety first), resolved or all; ?driver= for one driver. */
  app.get('/v1/admin/trip-reports', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const q = z.object({ status: z.enum(['active', 'resolved', 'all']).default('active'), driver: z.string().uuid().optional() }).parse(req.query);
    const [reports, open] = await Promise.all([
      db.query(
        `SELECT r.id, r.trip_id, r.reported_by, r.category, r.message, r.status, r.staff_note, r.handled_at, r.created_at,
                hu.full_name AS handled_by_name, t.service_type, t.status AS trip_status, t.requested_at, t.pickup_address, t.dropoff_address,
                r.driver_id, d.fleet_number AS driver_number, du.full_name AS driver_name, du.phone_e164 AS driver_phone,
                t.customer_id AS rider_id, ru.full_name AS rider_name, ru.phone_e164 AS rider_phone
           FROM trip_reports r JOIN trips t ON t.id = r.trip_id
           LEFT JOIN drivers d ON d.id = r.driver_id LEFT JOIN users du ON du.id = d.user_id
           LEFT JOIN users ru ON ru.id = t.customer_id LEFT JOIN users hu ON hu.id = r.handled_by
          WHERE ($1 = 'all' OR ($1 = 'resolved') = (r.status = 'resolved')) AND ($2::uuid IS NULL OR r.driver_id = $2)
          ORDER BY (r.status <> 'resolved' AND r.category = 'safety') DESC, r.created_at DESC LIMIT 200`, [q.status, q.driver ?? null]),
      db.query(`SELECT count(*)::int AS n FROM trip_reports WHERE status = 'open'`),
    ]);
    return { reports: reports.rows, open: open.rows[0].n };
  });

  app.patch('/v1/admin/trip-reports/:id', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = Id.parse(req.params);
    const b = ReportPatch.safeParse(req.body ?? {});
    if (!b.success) return reply.status(400).send({ error: 'invalid_report' });
    const row = (await db.query(
      `UPDATE trip_reports SET status = COALESCE($2, status), staff_note = CASE WHEN $3 THEN $4 ELSE staff_note END, handled_by = $5, handled_at = now()
        WHERE id = $1 RETURNING id, status, staff_note, handled_at`,
      [id, b.data.status ?? null, b.data.note !== undefined, b.data.note || null, me.userId])).rows[0];
    return row ?? reply.status(404).send({ error: 'report_not_found' });
  });
}

/** Trips offered to a driver who never took them, latest answer per trip, newest first. */
export async function missedOffers(db: pg.Pool, driverId: string, limit: number) {
  const { rows } = await db.query(
    `SELECT o.trip_id, o.result, o.offered_at, t.service_type, t.pickup_address, t.dropoff_address, t.distance_m, t.total_cents AS estimate_cents
       FROM (SELECT DISTINCT ON (trip_id) trip_id, result, offered_at FROM driver_offers
              WHERE driver_id = $1 AND offered_at > now() - make_interval(days => ${MISSED_DAYS}) ORDER BY trip_id, offered_at DESC) o
       JOIN trips t ON t.id = o.trip_id
      WHERE o.result IN ('timeout', 'declined') AND t.driver_id IS DISTINCT FROM $1
      ORDER BY o.offered_at DESC LIMIT $2`, [driverId, limit]);
  return rows;
}
