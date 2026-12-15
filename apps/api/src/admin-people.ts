import { logDriverEvent } from './driver-events';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, isSuperAdmin, normalizeUsername, requireRole, STAFF_ROLES, type StaffRole } from './auth';
import { hashPassword, passwordProblem, temporaryPassword } from './staff-password';
import { vehicleView } from './quebec/routes';
import { driverRatingSql, summary } from './ratings';

/**
 * Staff tools about people (behind the /v1/admin/ staff check in routes.ts):
 *   GET    /v1/admin/drivers/:id          one driver: account, documents (not for finance/dispatch), car, ratings, offers
 *                                         accepted, online hours, recent trips, earnings by month and payouts (not for
 *                                         dispatch), staff notes, status history and audit trail
 *   POST   /v1/admin/drivers/:id/notes    { note } a staff note on the driver (every staff role)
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

export function registerAdminPeople(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;

  app.get('/v1/admin/drivers/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const d = (await db.query(
      `SELECT d.id, d.user_id, u.full_name, u.phone_e164 AS phone, u.email, u.locale, u.disabled_at, u.created_at AS user_created_at,
              d.driver_class, d.vehicle_type, d.passenger_seats, d.status, d.taxi_approved, d.can_deliver_parcel, d.active_mode, d.created_at, d.tax_remitter,
              d.gst_hst_number, d.qst_number, d.licence_file_number, d.registered_at, d.struck_off_at, d.conditions_verified_at,
              d.current_vehicle_id, j.code AS home_jurisdiction,
              (SELECT max(last_used_at) FROM auth_sessions a WHERE a.user_id = d.user_id AND a.app_role = 'driver') AS last_seen_at
         FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id
        WHERE d.id = $1 AND d.deleted_at IS NULL`, [id])).rows[0];
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });
    // Identity documents stay with staff who review them: never shown to accounting or dispatch.
    const seesDocuments = !['finance', 'dispatcher'].includes(req.auth?.staffRole ?? '');
    const seesMoney = req.auth?.staffRole !== 'dispatcher';

    const [docs, car, stats, money, offers, rating, hours, trips, months, transfers, account, events, cancels] = await Promise.all([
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
        `SELECT COALESCE(sum(amount_cents - reversed_cents) FILTER (WHERE status = 'sent' AND sent_at > now() - interval '30 days'), 0)::int AS paid_30d_cents,
                COALESCE(sum(amount_cents - reversed_cents) FILTER (WHERE status = 'sent'), 0)::int AS paid_all_cents,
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
                   SELECT trip_id, stars, comment, created_at FROM trip_ratings WHERE driver_id = $1 AND comment IS NOT NULL ORDER BY created_at DESC LIMIT 10) c) AS comments,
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
        `SELECT t.id, t.trip_id, (t.amount_cents - t.reversed_cents)::int AS amount_cents, t.status, t.created_at, t.sent_at, p.kind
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
    ]);
    const { current_vehicle_id: _v, ...driver } = d;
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
      offers: { ...o, acceptance_rate: o.offered ? o.accepted / o.offered : null },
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
