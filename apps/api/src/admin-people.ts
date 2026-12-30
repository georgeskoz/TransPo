import { logDriverEvent } from './driver-events';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, isSuperAdmin, normalizeUsername, requireRole, STAFF_ROLES, type StaffRole } from './auth';
import { hashPassword, passwordProblem, temporaryPassword } from './staff-password';
import { lowEmission, VehicleBody, vehicleView } from './quebec/routes';
import { driverRatingSql, summary } from './ratings';
import type { DriverPhotos } from './driver-photo';
import { missedOffers } from './ride-records';

/**
 * Staff tools about people (behind the /v1/admin/ staff check in routes.ts):
 *   GET    /v1/admin/drivers/:id          one driver: account, documents (not for finance/dispatch), car, ratings, offers
 *                                         accepted, online hours, recent trips, earnings by month and payouts (not for
 *                                         dispatch), staff notes, status history and audit trail
 *   POST   /v1/admin/drivers/:id/notes    { note } a staff note on the driver (every staff role)
 *   PATCH  /v1/admin/drivers/:id/profile  corrects driver ID (fleet number), name, language, area, class, vehicle type, taxi rights, CTQ register,
 *                                         conditions checked, licence file, GST and QST numbers (admins only, logged)
 *   PUT    /v1/admin/drivers/:id/vehicle  enters or corrects the driver's car (admins only, logged)
 *   POST   /v1/admin/users/:id/disable    blocks sign-in and ends every session (reason kept in the log)
 *   POST   /v1/admin/users/:id/enable     lets the person sign in again
 *   GET    /v1/admin/staff                who can open the portal
 *   POST   /v1/admin/staff                { username, full_name?, email?, staff_role, password? } adds a staff member
 *                                         with a temporary password (super admins only)
 *   PATCH  /v1/admin/staff/:userId        { staff_role?, username?, full_name? } changes a staff member (super admins only)
 *   POST   /v1/admin/staff/:userId/password  { password? } sets a new temporary password, unlocks the account and
 *                                         signs them out (super admins only)
 *   DELETE /v1/admin/staff/:userId        removes portal access and signs them out (super admins only)
 *
 * Staff sign in with username (or email) + password only (auth.ts). Roles and what they open: staff-access.ts. There is no "forgot password": a super admin sets a
 * temporary password (typed, or generated and shown once) and gives it to the person, who must choose their
 * own at the next sign-in. Reviewers can look but not change accounts; admins can change accounts but not staff.
 */

const Id = z.object({ id: z.string().uuid() });
const Reason = z.object({ reason: z.string().trim().min(3).max(500) });
const StaffRoleEnum = z.enum(STAFF_ROLES as [StaffRole, ...StaffRole[]]);
const StaffBody = z.object({
  username: z.string().max(60),
  email: z.string().trim().toLowerCase().email().max(200).optional().or(z.literal('').transform(() => undefined)),
  full_name: z.string().trim().min(1).max(120).optional(),
  staff_role: StaffRoleEnum.default('reviewer'),
  /** Temporary password typed by the super admin. Left out: one is generated and returned once. */
  password: z.string().max(201).optional(),
});
const PasswordBody = z.object({ password: z.string().max(201).optional() });
const StaffPatch = z.object({ staff_role: StaffRoleEnum.optional(), username: z.string().max(60).optional(), full_name: z.string().trim().min(1).max(120).optional() });

/** '' from a cleared form field means "remove it". */
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const taxNo = (re: RegExp) => z.preprocess(blank, z.string().trim().regex(re).transform((v) => v.replace(/\s+/g, '').toUpperCase()).nullable().optional());
/** What staff may correct on a driver's profile (PATCH: only the fields sent change). */
const ProfilePatch = z.object({
  /** Driver ID / roof-light number (00, 07, 123...). Must be free. */
  fleet_number: z.number().int().min(0).max(9999).optional(),
  full_name: z.string().trim().min(1).max(120).optional(),
  locale: z.enum(['fr-CA', 'en-CA']).optional(),
  /** Jurisdiction code of the driver's home area, e.g. CA-QC-GATINEAU; null = none. */
  home_jurisdiction: z.preprocess(blank, z.string().trim().max(60).nullable().optional()),
  driver_class: z.enum(['taxi_and_delivery', 'delivery_only']).optional(),
  vehicle_type: z.enum(['car', 'suv_van', 'ebike_scooter', 'bicycle']).optional(),
  taxi_approved: z.boolean().optional(),
  /** In the CTQ drivers register (s. 27): false strikes them off, true (re)registers them. */
  in_register: z.boolean().optional(),
  /** Staff checked the conditions of s. 27 (licence, record...): true stamps today, false clears it. */
  conditions_checked: z.boolean().optional(),
  licence_file_number: z.preprocess(blank, z.string().trim().min(5).max(20).nullable().optional()),
  gst_hst_number: taxNo(/^\d{9}\s?RT\s?\d{4}$/i),
  qst_number: taxNo(/^\d{10}\s?TQ\s?\d{4}$/i),
  /** Why, kept with the change in the history. */
  reason: z.string().trim().max(500).optional(),
}).strict();
const StaffVehicleBody = VehicleBody.omit({ licence_file_number: true }).extend({
  colour: z.preprocess(blank, z.string().trim().max(30).nullable().optional()),
  reason: z.string().trim().max(500).optional(),
});

export function registerAdminPeople(app: FastifyInstance, deps: { db: pg.Pool; photos: DriverPhotos; onDriverChanged?: (driverId: string) => Promise<void> }) {
  const { db } = deps;

  app.get('/v1/admin/drivers/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const d = (await db.query(
      `SELECT d.id, d.user_id, u.full_name, u.phone_e164 AS phone, u.email, u.locale, u.disabled_at, u.created_at AS user_created_at,
              d.fleet_number, d.driver_class, d.vehicle_type, d.passenger_seats, d.status, d.taxi_approved, d.test_driver, d.can_deliver_parcel, d.active_mode, d.created_at, d.tax_remitter,
              d.gst_hst_number, d.qst_number, d.licence_file_number, d.registered_at, d.struck_off_at, d.conditions_verified_at,
              d.current_vehicle_id, d.photo_storage_key, d.home_address, j.code AS home_jurisdiction,
              (SELECT max(last_used_at) FROM auth_sessions a WHERE a.user_id = d.user_id AND a.app_role = 'driver') AS last_seen_at
         FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id
        WHERE d.id = $1 AND d.deleted_at IS NULL`, [id])).rows[0];
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });
    // Identity documents stay with staff who review them: never shown to accounting or dispatch.
    const seesDocuments = !['finance', 'dispatcher'].includes(req.auth?.staffRole ?? '');
    const seesMoney = req.auth?.staffRole !== 'dispatcher';

    const [docs, car, stats, money, offers, rating, hours, trips, months, transfers, account, events, cancels, missed] = await Promise.all([
      seesDocuments ? db.query(
        `SELECT p.id, j.code AS jurisdiction_code, p.permit_type, p.verified_status AS status,
                to_char(p.issued_at, 'YYYY-MM-DD') AS issued_at, to_char(p.expires_at, 'YYYY-MM-DD') AS expires_at,
                p.created_at, p.reviewed_at, p.review_note, p.storage_key IS NOT NULL AS has_document,
                coalesce(r.full_name, r.email) AS reviewed_by
           FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id LEFT JOIN users r ON r.id = p.reviewed_by
          WHERE p.driver_id = $1 ORDER BY p.created_at DESC`, [id]) : null,
      d.current_vehicle_id ? db.query(`SELECT * FROM vehicles WHERE id = $1`, [d.current_vehicle_id]) : null,
      db.query(
        `SELECT count(*) FILTER (WHERE status = 'completed')::int AS completed,
                count(*) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days')::int AS completed_30d,
                count(*) FILTER (WHERE status = 'cancelled' AND requested_at > now() - interval '30 days')::int AS cancelled_30d,
                count(*) FILTER (WHERE status = 'cancelled' AND cancelled_by = 'rider' AND requested_at > now() - interval '30 days')::int AS cancelled_by_rider_30d,
                count(*) FILTER (WHERE status = 'cancelled' AND cancelled_by = 'staff' AND requested_at > now() - interval '30 days')::int AS cancelled_by_staff_30d,
                count(*) FILTER (WHERE status = 'completed' AND service_type = 'taxi')::int AS taxi_completed,
                count(*) FILTER (WHERE status = 'completed' AND service_type = 'parcel')::int AS parcel_completed,
                COALESCE(sum(charged_cents) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS charged_30d_cents,
                COALESCE(sum(platform_fee_cents) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS fee_30d_cents,
                COALESCE(sum(tip_cents) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS tips_30d_cents,
                COALESCE(sum(distance_m) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS distance_30d_m,
                min(requested_at) FILTER (WHERE status = 'completed') AS first_trip_at,
                max(requested_at) AS last_trip_at
           FROM trips WHERE driver_id = $1`, [id]),
      db.query(
        `SELECT COALESCE(sum(amount_cents - reversed_cents - COALESCE(cash_offset_cents, 0)) FILTER (WHERE status = 'sent' AND sent_at > now() - interval '30 days'), 0)::int AS paid_30d_cents,
                COALESCE(sum(amount_cents - reversed_cents - COALESCE(cash_offset_cents, 0)) FILTER (WHERE status = 'sent'), 0)::int AS paid_all_cents,
                COALESCE(sum(amount_cents - reversed_cents) FILTER (WHERE status = 'held'), 0)::int AS held_cents,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
           FROM driver_transfers WHERE driver_id = $1`, [id]),
      db.query(
        `SELECT count(*)::int AS offered, count(*) FILTER (WHERE result = 'accepted')::int AS accepted,
                count(*) FILTER (WHERE result = 'declined')::int AS declined, count(*) FILTER (WHERE result = 'timeout')::int AS missed
           FROM driver_offers WHERE driver_id = $1 AND offered_at > now() - interval '30 days'`, [id]),
      db.query(
        `SELECT round(avg(stars), 2)::float AS average, count(*)::int AS count,
                round(avg(stars) FILTER (WHERE created_at > now() - interval '30 days'), 2)::float AS average_30d,
                count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS count_30d,
                (SELECT coalesce(jsonb_object_agg(stars, n), '{}') FROM (SELECT stars, count(*)::int AS n FROM trip_ratings WHERE driver_id = $1 GROUP BY stars) x) AS by_stars,
                (SELECT coalesce(jsonb_agg(c ORDER BY c.created_at DESC), '[]') FROM (
                   SELECT trip_id, stars, comment, reasons, created_at FROM trip_ratings WHERE driver_id = $1 AND (comment IS NOT NULL OR reasons <> '[]') ORDER BY created_at DESC LIMIT 10) c) AS comments,
                ${driverRatingSql('$1::uuid')} AS recent
           FROM trip_ratings WHERE driver_id = $1`, [id]),
      db.query(
        `SELECT COALESCE(sum(extract(epoch FROM (LEAST(coalesce(ended_at, now()), now()) - GREATEST(started_at, now() - interval '7 days'))))
                  FILTER (WHERE coalesce(ended_at, now()) > now() - interval '7 days'), 0)::int AS online_7d_s,
                COALESCE(sum(extract(epoch FROM (coalesce(ended_at, now()) - GREATEST(started_at, now() - interval '30 days'))))
                  FILTER (WHERE coalesce(ended_at, now()) > now() - interval '30 days'), 0)::int AS online_30d_s,
                count(*) FILTER (WHERE started_at > now() - interval '30 days')::int AS shifts_30d,
                max(started_at) AS last_shift_at, bool_or(ended_at IS NULL) AS on_shift
           FROM driver_shifts WHERE driver_id = $1`, [id]),
      db.query(
        `SELECT t.id, t.service_type, t.status, t.requested_at, t.completed_at, t.pickup_address, t.dropoff_address, t.distance_m,
                coalesce(t.charged_cents, t.total_cents) AS amount_cents, t.platform_fee_cents AS fee_cents, t.tip_cents, t.cancelled_by,
                r.stars, u.full_name AS rider_name, cx.reason AS cancel_reason
           FROM trips t JOIN users u ON u.id = t.customer_id LEFT JOIN trip_ratings r ON r.trip_id = t.id
           LEFT JOIN LATERAL (SELECT c.reason FROM trip_cancellations c WHERE c.trip_id = t.id AND c.outcome = 'cancelled' ORDER BY c.created_at DESC LIMIT 1) cx ON t.status = 'cancelled'
          WHERE t.driver_id = $1 ORDER BY t.requested_at DESC LIMIT 25`, [id]),
      seesMoney ? db.query(
        `SELECT to_char(date_trunc('month', t.created_at AT TIME ZONE 'America/Toronto'), 'YYYY-MM') AS month,
                count(DISTINCT t.trip_id)::int AS trips,
                sum(t.amount_cents - t.reversed_cents)::int AS earned_cents,
                sum(coalesce((t.breakdown->>'tip_cents')::int, 0))::int AS tips_cents,
                sum(coalesce((t.breakdown->>'tax_cents')::int, 0))::int AS tax_cents,
                sum(coalesce((t.breakdown->>'platform_fee_cents')::int, 0))::int AS fee_cents
           FROM driver_transfers t
          WHERE t.driver_id = $1 AND t.created_at > date_trunc('month', now()) - interval '11 months'
          GROUP BY 1 ORDER BY 1 DESC`, [id]) : null,
      seesMoney ? db.query(
        `SELECT t.id, t.trip_id, (t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0))::int AS amount_cents, t.status, t.created_at, t.sent_at, p.kind
           FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
          WHERE t.driver_id = $1 ORDER BY t.created_at DESC LIMIT 20`, [id]) : null,
      seesMoney ? db.query(
        `SELECT stripe_account, details_submitted, payouts_enabled, transfers_active, requirements_due, created_at, updated_at
           FROM driver_payout_accounts WHERE driver_id = $1 ORDER BY (stripe_account = 'taxi') DESC`, [id]) : null,
      db.query(
        `SELECT e.id, e.kind, e.detail, e.note, e.created_at, e.staff_user_id, coalesce(s.username, u.full_name, u.email) AS staff_name
           FROM driver_events e LEFT JOIN users u ON u.id = e.staff_user_id LEFT JOIN staff_members s ON s.user_id = e.staff_user_id
          WHERE e.driver_id = $1
         UNION ALL
         SELECT a.id, 'trip_' || a.action, jsonb_build_object('trip_id', a.trip_id, 'to', CASE WHEN a.to_driver_id = $1 THEN 'this' END), a.reason, a.created_at,
                a.staff_user_id, coalesce(s.username, u.full_name, u.email)
           FROM trip_staff_actions a LEFT JOIN users u ON u.id = a.staff_user_id LEFT JOIN staff_members s ON s.user_id = a.staff_user_id
          WHERE a.from_driver_id = $1 OR a.to_driver_id = $1
          ORDER BY created_at DESC LIMIT 200`, [id]),
      // Cancels by this driver (also the trips that went to another driver after) and by riders on this
      // driver's trips, by reason, so staff can spot patterns (often late, low rating, many no-shows...).
      db.query(
        `SELECT
           (SELECT coalesce(jsonb_object_agg(reason, n), '{}') FROM (SELECT reason, count(*)::int AS n FROM trip_cancellations
              WHERE driver_id = $1 AND cancelled_by = 'driver' AND created_at > now() - interval '30 days' GROUP BY reason) x) AS by_driver_30d,
           (SELECT coalesce(jsonb_object_agg(reason, n), '{}') FROM (SELECT reason, count(*)::int AS n FROM trip_cancellations
              WHERE driver_id = $1 AND cancelled_by = 'rider' AND created_at > now() - interval '30 days' GROUP BY reason) x) AS by_rider_30d,
           (SELECT coalesce(jsonb_object_agg(reason, n), '{}') FROM (SELECT reason, count(*)::int AS n FROM trip_cancellations
              WHERE driver_id = $1 AND cancelled_by = 'driver' GROUP BY reason) x) AS by_driver_all,
           (SELECT count(*)::int FROM trip_cancellations WHERE driver_id = $1 AND cancelled_by = 'driver' AND outcome = 'redispatched'
              AND created_at > now() - interval '30 days') AS redispatched_30d,
           (SELECT coalesce(jsonb_agg(c ORDER BY c.created_at DESC), '[]') FROM (
              SELECT trip_id, cancelled_by, reason, note, trip_status, outcome, created_at FROM trip_cancellations
               WHERE driver_id = $1 ORDER BY created_at DESC LIMIT 15) c) AS recent`, [id]),
      missedOffers(db, id, 25),
    ]);
    const { current_vehicle_id: _v, photo_storage_key, ...rest } = d;
    // The home address follows the identity documents: only staff who review them see it.
    const driver = { ...rest, home_address: seesDocuments ? rest.home_address : null, photo_url: await deps.photos.url(photo_storage_key).catch(() => null) };
    const o = offers.rows[0];
    const s = stats.rows[0];
    const cx = cancels.rows[0];
    // Trips this driver dropped and that went to someone else are no longer theirs, but still count here.
    const ended = s.completed_30d + s.cancelled_30d + cx.redispatched_30d;
    const allEvents = events.rows;
    const statusHistory = [
      ...allEvents.filter((e) => e.kind === 'status' || e.kind === 'account_disabled' || e.kind === 'account_enabled'),
      { id: 'signed-up', kind: 'signed_up', detail: { to: 'pending_review' }, note: null, created_at: d.created_at, staff_user_id: null, staff_name: null },
    ];
    return {
      driver,
      /** null: this staff role doesn't see identity documents. */
      documents: docs ? docs.rows : null,
      vehicle: car?.rows[0] ? { ...vehicleView(car.rows[0]).vehicle, conditions_verified_at: car.rows[0].conditions_verified_at, created_at: car.rows[0].created_at } : null,
      stats: {
        ...s,
        cancelled_by_driver_30d: Object.values(cx.by_driver_30d as Record<string, number>).reduce((a, b) => a + b, 0),
        /** Share of trips assigned in 30 days that ended cancelled (by the rider, the driver or staff) or that the driver dropped. */
        cancellation_rate: ended ? (s.cancelled_30d + cx.redispatched_30d) / ended : null,
      },
      cancellations: { by_driver_30d: cx.by_driver_30d, by_rider_30d: cx.by_rider_30d, by_driver_all: cx.by_driver_all, recent: cx.recent },
      offers: { ...o, acceptance_rate: o.offered ? o.accepted / o.offered : null, recent_missed: missed },
      // low: flagged for staff (average of the last 50 ratings under 4.0, with 5 or more). Nobody is blocked automatically.
      rating: (({ recent, ...r }) => ({ ...r, average_recent: summary(recent).average, low: summary(recent).low }))(rating.rows[0]),
      online: hours.rows[0],
      trips: trips.rows,
      payouts: money.rows[0] && seesMoney ? money.rows[0] : null,
      earnings: months ? months.rows : null,
      transfers: transfers ? transfers.rows : null,
      payout_account: account ? account.rows[0] ?? null : null,
      /** One per Stripe account the driver is paid through (taxi rides, parcel deliveries). */
      payout_accounts: account ? account.rows : [],
      notes: allEvents.filter((e) => e.kind === 'note'),
      status_history: statusHistory,
      audit: allEvents,
      /** Admins and super admins can correct the profile and car (PATCH .../profile, PUT .../vehicle). */
      can_edit: !!req.auth && isAdminStaff(req.auth),
      /** Areas a driver can be attached to, for the edit form. */
      areas: (await db.query(`SELECT code, name FROM jurisdictions WHERE is_active AND level <> 'country' ORDER BY code`)).rows,
    };
  });

  /** A staff note on a driver (any staff role). Kept in the driver's audit trail; never shown to the driver. */
  app.post('/v1/admin/drivers/:id/notes', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    const { id } = Id.parse(req.params);
    const b = z.object({ note: z.string().trim().min(1).max(2000) }).safeParse(req.body ?? {});
    if (!b.success) return reply.status(400).send({ error: 'note_required' });
    if (!(await db.query(`SELECT 1 FROM drivers WHERE id = $1 AND deleted_at IS NULL`, [id])).rowCount) return reply.status(404).send({ error: 'driver_not_found' });
    await logDriverEvent(db, id, a.userId, 'note', {}, b.data.note);
    const row = (await db.query(
      `SELECT e.id, e.kind, e.detail, e.note, e.created_at, e.staff_user_id, coalesce(s.username, u.full_name, u.email) AS staff_name
         FROM driver_events e LEFT JOIN users u ON u.id = e.staff_user_id LEFT JOIN staff_members s ON s.user_id = e.staff_user_id
        WHERE e.driver_id = $1 AND e.kind = 'note' ORDER BY e.created_at DESC LIMIT 1`, [id])).rows[0];
    return reply.status(201).send(row);
  });

  /**
   * Staff correct a driver's profile, before or after approval (admins and super admins only). Only the fields
   * sent change; each change goes in the driver's history with its old and new value. Taxi rides are switched
   * off (and the driver taken out of taxi mode) when the class or vehicle no longer allows them.
   */
  app.patch('/v1/admin/drivers/:id/profile', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    const parsed = ProfilePatch.safeParse(req.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_profile', detail: parsed.error.issues.map((i) => i.path.join('.')).join(', ') });
    const b = parsed.data;
    let changed: string[] = [];
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const cur = (await client.query(
        `SELECT d.user_id, d.fleet_number, u.full_name, u.locale, j.code AS home_jurisdiction, d.driver_class, d.vehicle_type, d.taxi_approved, d.active_mode,
                d.can_deliver_parcel, d.registered_at, d.struck_off_at, d.conditions_verified_at, d.licence_file_number, d.gst_hst_number, d.qst_number
           FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id
          WHERE d.id = $1 AND d.deleted_at IS NULL FOR UPDATE OF d`, [id])).rows[0];
      if (!cur) { await client.query('ROLLBACK'); return reply.status(404).send({ error: 'driver_not_found' }); }

      const was = {
        fleet_number: cur.fleet_number as number | null, full_name: cur.full_name, locale: cur.locale, home_jurisdiction: cur.home_jurisdiction, driver_class: cur.driver_class,
        vehicle_type: cur.vehicle_type, taxi_approved: cur.taxi_approved, in_register: !!cur.registered_at && !cur.struck_off_at,
        conditions_checked: !!cur.conditions_verified_at, licence_file_number: cur.licence_file_number,
        gst_hst_number: cur.gst_hst_number, qst_number: cur.qst_number,
      };
      const { reason, ...fields } = b;
      const next = { ...was, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) } as typeof was;
      // Taxi needs the taxi class and a car: say so if staff asked for it, else switch taxi off with the change.
      const taxiPossible = next.driver_class === 'taxi_and_delivery' && !['ebike_scooter', 'bicycle'].includes(next.vehicle_type);
      if (next.taxi_approved && !taxiPossible) {
        if (b.taxi_approved) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'taxi_not_possible' }); }
        next.taxi_approved = false;
      }
      if (next.fleet_number !== was.fleet_number) {
        const holder = (await client.query(
          `SELECT coalesce(u.full_name, u.phone_e164) AS name FROM drivers d JOIN users u ON u.id = d.user_id
            WHERE d.fleet_number = $1 AND d.id <> $2 AND d.deleted_at IS NULL`, [next.fleet_number, id])).rows[0];
        if (holder) { await client.query('ROLLBACK'); return reply.status(409).send({ error: 'fleet_number_taken', detail: holder.name ?? '' }); }
      }
      let jurisdictionId: string | null = null;
      if (next.home_jurisdiction) {
        jurisdictionId = (await client.query(`SELECT id FROM jurisdictions WHERE code = $1`, [next.home_jurisdiction])).rows[0]?.id ?? null;
        if (!jurisdictionId) { await client.query('ROLLBACK'); return reply.status(400).send({ error: 'unknown_area' }); }
      }
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const k of Object.keys(was) as (keyof typeof was)[]) if (was[k] !== next[k]) changes[k] = { from: was[k], to: next[k] };
      if (!Object.keys(changes).length) { await client.query('ROLLBACK'); return { unchanged: true, changed: [] }; }

      if ('full_name' in changes || 'locale' in changes) {
        await client.query(`UPDATE users SET full_name = $2, locale = $3 WHERE id = $1`, [cur.user_id, next.full_name, next.locale]);
      }
      // Without taxi rights the driver leaves taxi mode: deliveries only if they can, else offline.
      const mode = next.taxi_approved || !['taxi', 'both'].includes(cur.active_mode) ? cur.active_mode
        : cur.active_mode === 'both' && cur.can_deliver_parcel ? 'parcel' : 'offline';
      await client.query(
        `UPDATE drivers SET fleet_number = $14, home_jurisdiction_id = $2, driver_class = $3, vehicle_type = $4, taxi_approved = $5, active_mode = $6,
                licence_file_number = $7, gst_hst_number = $8, qst_number = $9,
                registered_at = CASE WHEN NOT $10::boolean THEN registered_at
                                     WHEN $11::boolean THEN (CASE WHEN struck_off_at IS NOT NULL OR registered_at IS NULL THEN now() ELSE registered_at END)
                                     ELSE registered_at END,
                struck_off_at = CASE WHEN NOT $10::boolean THEN struck_off_at
                                     WHEN $11::boolean THEN NULL
                                     WHEN registered_at IS NOT NULL THEN COALESCE(struck_off_at, now()) ELSE struck_off_at END,
                conditions_verified_at = CASE WHEN NOT $12::boolean THEN conditions_verified_at
                                              WHEN $13::boolean THEN COALESCE(conditions_verified_at, now()) ELSE NULL END
          WHERE id = $1`,
        [id, jurisdictionId, next.driver_class, next.vehicle_type, next.taxi_approved, mode, next.licence_file_number, next.gst_hst_number,
          next.qst_number, 'in_register' in changes, next.in_register, 'conditions_checked' in changes, next.conditions_checked, next.fleet_number]);
      await logDriverEvent(client, id, a.userId, 'profile_updated', { changes }, reason);
      await client.query('COMMIT');
      changed = Object.keys(changes);
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') return reply.status(409).send({ error: 'fleet_number_taken', detail: '' });
      throw e;
    } finally {
      client.release();
    }
    await deps.onDriverChanged?.(id);
    req.log.info({ driver: id, by: a.userId }, 'driver profile changed by staff');
    return { unchanged: false, changed };
  });

  /**
   * Staff enter or correct the driver's car (admins and super admins only). A car already in the register stays
   * registered: staff are the ones who check it. Each change goes in the driver's history.
   */
  app.put('/v1/admin/drivers/:id/vehicle', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    const parsed = StaffVehicleBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_vehicle', detail: parsed.error.issues.map((i) => i.path.join('.')).join(', ') });
    const { reason, ...b } = parsed.data;
    const v = {
      owner_name: b.owner_name, owner_contact: b.owner_contact ?? null, owner_identifier: b.owner_identifier ?? null,
      registration_record_number: b.registration_record_number ?? null, plate: b.plate, vin: b.vin, make: b.make, model: b.model,
      model_year: b.model_year, colour: b.colour ?? null, odometer_km_at_registration: b.odometer_km ?? null, category: b.category,
      has_taximeter: b.has_taximeter, has_domelight: b.has_domelight, engine_type: b.engine_type, low_emission: lowEmission(b.engine_type),
    };
    const cols = Object.keys(v) as (keyof typeof v)[];
    const client = await db.connect();
    let vehicleId: string;
    try {
      await client.query('BEGIN');
      const d = (await client.query(`SELECT id, current_vehicle_id FROM drivers WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!d) { await client.query('ROLLBACK'); return reply.status(404).send({ error: 'driver_not_found' }); }
      const cur = d.current_vehicle_id
        ? (await client.query(`SELECT * FROM vehicles WHERE id = $1 AND struck_off_at IS NULL FOR UPDATE`, [d.current_vehicle_id])).rows[0] : null;
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (cur) {
        for (const k of cols) if ((cur[k] ?? null) !== v[k]) changes[k] = { from: cur[k] ?? null, to: v[k] };
        if (!Object.keys(changes).length) { await client.query('ROLLBACK'); return { unchanged: true, changed: [] }; }
        await client.query(`UPDATE vehicles SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [cur.id, ...cols.map((k) => v[k])]);
        vehicleId = cur.id;
      } else {
        vehicleId = (await client.query(
          `INSERT INTO vehicles (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, cols.map((k) => v[k]))).rows[0].id;
        await client.query(`UPDATE drivers SET current_vehicle_id = $2 WHERE id = $1`, [id, vehicleId]);
        for (const k of ['make', 'model', 'model_year', 'plate', 'colour', 'category'] as const) changes[k] = { from: null, to: v[k] };
      }
      await logDriverEvent(client, id, a.userId, 'vehicle_updated', { plate: v.plate, created: !cur, changes }, reason);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') return reply.status(409).send({ error: 'vehicle_already_registered' });
      throw e;
    } finally {
      client.release();
    }
    await deps.onDriverChanged?.(id);
    req.log.info({ driver: id, vehicle: vehicleId, by: a.userId }, 'driver vehicle changed by staff');
    return vehicleView((await db.query(`SELECT * FROM vehicles WHERE id = $1`, [vehicleId])).rows[0]);
  });

  async function setDisabled(req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply, disable: boolean) {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    const { reason } = disable ? Reason.parse(req.body ?? {}) : { reason: (req.body as { reason?: string } | undefined)?.reason ?? null };
    if (id === a.userId) return reply.status(409).send({ error: 'cannot_disable_self' });
    const row = (await db.query(
      `UPDATE users SET disabled_at = CASE WHEN $2 THEN COALESCE(disabled_at, now()) ELSE NULL END
        WHERE id = $1 AND deleted_at IS NULL RETURNING id, disabled_at`, [id, disable])).rows[0];
    if (!row) return reply.status(404).send({ error: 'account_not_found' });
    if (disable) {
      await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
      // A disabled driver goes offline at once so dispatch stops offering them trips.
      await db.query(`UPDATE drivers SET active_mode = 'offline' WHERE user_id = $1`, [id]);
    }
    await logDriverEvent(db, { userId: id }, a.userId, disable ? 'account_disabled' : 'account_enabled', {}, reason);
    req.log.info({ user: id, by: a.userId, disabled: disable, reason }, disable ? 'account disabled by staff' : 'account enabled by staff');
    return row;
  }
  app.post('/v1/admin/users/:id/disable', (req, reply) => setDisabled(req, reply, true));
  app.post('/v1/admin/users/:id/enable', (req, reply) => setDisabled(req, reply, false));

  app.get('/v1/admin/staff', async () => {
    const { rows } = await db.query(
      `SELECT s.user_id, s.username, u.email, u.full_name, s.staff_role, s.created_at, u.disabled_at, s.password_set_at, s.must_change_password,
              (s.password_hash IS NOT NULL) AS has_password, coalesce(s.locked_until > now(), false) AS locked,
              (SELECT max(last_used_at) FROM auth_sessions a WHERE a.user_id = s.user_id AND a.app_role = 'admin') AS last_seen_at
         FROM staff_members s JOIN users u ON u.id = s.user_id ORDER BY s.created_at`);
    return rows;
  });

  /** The typed temporary password if it is good enough, else a generated one. */
  function chosenPassword(typed: string | undefined, email: string | null): { password: string; generated: boolean } | { error: string } {
    if (typed === undefined || typed === '') return { password: temporaryPassword(), generated: true };
    const problem = passwordProblem(typed, email);
    return problem ? { error: problem } : { password: typed, generated: false };
  }

  app.post('/v1/admin/staff', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isSuperAdmin(a)) return reply.status(403).send({ error: 'super_admin_only' });
    const b = StaffBody.parse(req.body ?? {});
    const username = normalizeUsername(b.username);
    if (!username) return reply.status(400).send({ error: 'invalid_username' });
    if ((await db.query(`SELECT 1 FROM staff_members WHERE lower(username) = $1`, [username])).rowCount) return reply.status(409).send({ error: 'username_taken' });
    const pw = chosenPassword(b.password, username);
    if ('error' in pw) return reply.status(400).send({ error: pw.error });

    // With an email that already has an account (e.g. they also ride), that account gets portal access.
    let u: { id: string; deleted_at: Date | null; current_role: string | null } | undefined;
    if (b.email) {
      u = (await db.query(
        `INSERT INTO users (email, full_name) VALUES ($1, $2) ON CONFLICT ((lower(email))) DO UPDATE SET full_name = coalesce(users.full_name, EXCLUDED.full_name)
         RETURNING id, deleted_at, (SELECT staff_role FROM staff_members WHERE user_id = users.id) AS current_role`, [b.email, b.full_name ?? null])).rows[0];
      if (u!.deleted_at) return reply.status(409).send({ error: 'already_deleted' });
      if (u!.current_role) return reply.status(409).send({ error: 'already_staff' });
    } else {
      u = (await db.query(`INSERT INTO users (full_name) VALUES ($1) RETURNING id, NULL::timestamptz AS deleted_at, NULL AS current_role`, [b.full_name ?? username])).rows[0];
    }
    await db.query(
      `INSERT INTO staff_members (user_id, staff_role, username, password_hash, password_set_at, password_set_by, must_change_password)
       VALUES ($1, $2, $3, $4, now(), $5, true)`, [u!.id, b.staff_role, username, await hashPassword(pw.password), a.userId]);
    req.log.info({ staff: u!.id, role: b.staff_role, by: a.userId }, 'staff member added');
    // The temporary password is shown once, to the super admin who hands it over. Only its hash is kept.
    return { user_id: u!.id, username, email: b.email ?? null, staff_role: b.staff_role, created: true, ...(pw.generated ? { temporary_password: pw.password } : {}) };
  });

  app.patch('/v1/admin/staff/:id', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isSuperAdmin(a)) return reply.status(403).send({ error: 'super_admin_only' });
    const { id } = Id.parse(req.params);
    const b = StaffPatch.parse(req.body ?? {});
    const cur = (await db.query(`SELECT staff_role FROM staff_members WHERE user_id = $1`, [id])).rows[0];
    if (!cur) return reply.status(404).send({ error: 'not_staff' });
    if (id === a.userId && b.staff_role && b.staff_role !== 'super_admin') return reply.status(409).send({ error: 'cannot_demote_self' });
    let username: string | null = null;
    if (b.username !== undefined) {
      username = normalizeUsername(b.username);
      if (!username) return reply.status(400).send({ error: 'invalid_username' });
      if ((await db.query(`SELECT 1 FROM staff_members WHERE lower(username) = $1 AND user_id <> $2`, [username, id])).rowCount) return reply.status(409).send({ error: 'username_taken' });
    }
    await db.query(`UPDATE staff_members SET staff_role = coalesce($2, staff_role), username = coalesce($3, username) WHERE user_id = $1`, [id, b.staff_role ?? null, username]);
    if (b.full_name) await db.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [id, b.full_name]);
    // A new role applies at the next sign-in: end their portal sessions now.
    if (b.staff_role && b.staff_role !== cur.staff_role && id !== a.userId) {
      await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [id]);
    }
    req.log.info({ staff: id, by: a.userId, ...b }, 'staff member changed');
    const row = (await db.query(`SELECT s.user_id, s.username, u.email, u.full_name, s.staff_role FROM staff_members s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`, [id])).rows[0];
    return row;
  });

  app.post('/v1/admin/staff/:id/password', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isSuperAdmin(a)) return reply.status(403).send({ error: 'super_admin_only' });
    const { id } = Id.parse(req.params);
    // Your own password: change it from your account (needs the current one), not here.
    if (id === a.userId) return reply.status(409).send({ error: 'use_change_password' });
    const s = (await db.query(`SELECT coalesce(s.username, u.email) AS email FROM staff_members s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`, [id])).rows[0];
    if (!s) return reply.status(404).send({ error: 'not_staff' });
    const pw = chosenPassword(PasswordBody.parse(req.body ?? {}).password, s.email);
    if ('error' in pw) return reply.status(400).send({ error: pw.error });
    await db.query(
      `UPDATE staff_members SET password_hash = $2, password_set_at = now(), password_set_by = $3, must_change_password = true,
              failed_logins = 0, locked_until = NULL WHERE user_id = $1`, [id, await hashPassword(pw.password), a.userId]);
    await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [id]);
    req.log.info({ staff: id, by: a.userId }, 'staff password reset by super admin');
    return { user_id: id, ...(pw.generated ? { temporary_password: pw.password } : {}) };
  });

  app.delete('/v1/admin/staff/:id', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isSuperAdmin(a)) return reply.status(403).send({ error: 'super_admin_only' });
    const { id } = Id.parse(req.params);
    if (id === a.userId) return reply.status(409).send({ error: 'cannot_remove_self' });
    const r = await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [id]);
    if (!r.rowCount) return reply.status(404).send({ error: 'not_staff' });
    await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [id]);
    req.log.info({ staff: id, by: a.userId }, 'staff member removed');
    return { ok: true };
  });
}
