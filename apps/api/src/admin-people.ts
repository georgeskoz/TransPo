import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, isSuperAdmin, requireRole, type StaffRole } from './auth';
import { hashPassword, passwordProblem, temporaryPassword } from './staff-password';
import { vehicleView } from './quebec/routes';

/**
 * Staff tools about people (behind the /v1/admin/ staff check in routes.ts):
 *   GET    /v1/admin/drivers/:id          one driver: account, documents, car, trips and money (30 days)
 *   POST   /v1/admin/users/:id/disable    blocks sign-in and ends every session (reason kept in the log)
 *   POST   /v1/admin/users/:id/enable     lets the person sign in again
 *   GET    /v1/admin/staff                who can open the portal
 *   POST   /v1/admin/staff                { email, full_name?, staff_role, password? } adds a staff member with a
 *                                         password, or changes the role of an existing one (super admins only)
 *   POST   /v1/admin/staff/:userId/password  { password? } sets a new temporary password, unlocks the account and
 *                                         signs them out (super admins only)
 *   DELETE /v1/admin/staff/:userId        removes portal access and signs them out (super admins only)
 *
 * Staff sign in with email + password only (auth.ts). There is no "forgot password": a super admin sets a
 * temporary password (typed, or generated and shown once) and gives it to the person, who must choose their
 * own at the next sign-in. Reviewers can look but not change accounts; admins can change accounts but not staff.
 */

const Id = z.object({ id: z.string().uuid() });
const Reason = z.object({ reason: z.string().trim().min(3).max(500) });
const StaffRoleEnum = z.enum(['super_admin', 'admin', 'reviewer']);
const StaffBody = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  full_name: z.string().trim().min(1).max(120).optional(),
  staff_role: StaffRoleEnum.default('reviewer'),
  /** Temporary password typed by the super admin. Left out: one is generated and returned once. */
  password: z.string().max(201).optional(),
});
const PasswordBody = z.object({ password: z.string().max(201).optional() });

export function registerAdminPeople(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;

  app.get('/v1/admin/drivers/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const d = (await db.query(
      `SELECT d.id, d.user_id, u.full_name, u.phone_e164 AS phone, u.email, u.locale, u.disabled_at, d.driver_class, d.vehicle_type,
              d.status, d.taxi_approved, d.active_mode, d.created_at, d.tax_remitter, d.gst_hst_number, d.qst_number,
              d.licence_file_number, d.registered_at, d.struck_off_at, d.current_vehicle_id, j.code AS home_jurisdiction
         FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id
        WHERE d.id = $1 AND d.deleted_at IS NULL`, [id])).rows[0];
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });

    const [docs, car, stats, money] = await Promise.all([
      db.query(
        `SELECT p.id, j.code AS jurisdiction_code, p.permit_type, p.verified_status AS status,
                to_char(p.expires_at, 'YYYY-MM-DD') AS expires_at, p.created_at, p.reviewed_at, p.review_note,
                p.storage_key IS NOT NULL AS has_document
           FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id
          WHERE p.driver_id = $1 ORDER BY p.created_at DESC`, [id]),
      d.current_vehicle_id ? db.query(`SELECT * FROM vehicles WHERE id = $1`, [d.current_vehicle_id]) : null,
      db.query(
        `SELECT count(*) FILTER (WHERE status = 'completed')::int AS completed,
                count(*) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days')::int AS completed_30d,
                count(*) FILTER (WHERE status = 'cancelled' AND requested_at > now() - interval '30 days')::int AS cancelled_30d,
                COALESCE(sum(charged_cents) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS charged_30d_cents,
                COALESCE(sum(platform_fee_cents) FILTER (WHERE status = 'completed' AND completed_at > now() - interval '30 days'), 0)::int AS fee_30d_cents,
                max(requested_at) AS last_trip_at
           FROM trips WHERE driver_id = $1`, [id]),
      db.query(
        `SELECT COALESCE(sum(amount_cents - reversed_cents) FILTER (WHERE status = 'sent' AND sent_at > now() - interval '30 days'), 0)::int AS paid_30d_cents,
                COALESCE(sum(amount_cents - reversed_cents) FILTER (WHERE status = 'held'), 0)::int AS held_cents,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
           FROM driver_transfers WHERE driver_id = $1`, [id]),
    ]);
    const { current_vehicle_id: _v, ...driver } = d;
    return {
      driver,
      documents: docs.rows,
      vehicle: car?.rows[0] ? vehicleView(car.rows[0]).vehicle : null,
      stats: stats.rows[0],
      payouts: money.rows[0],
    };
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
    req.log.info({ user: id, by: a.userId, disabled: disable, reason }, disable ? 'account disabled by staff' : 'account enabled by staff');
    return row;
  }
  app.post('/v1/admin/users/:id/disable', (req, reply) => setDisabled(req, reply, true));
  app.post('/v1/admin/users/:id/enable', (req, reply) => setDisabled(req, reply, false));

  app.get('/v1/admin/staff', async () => {
    const { rows } = await db.query(
      `SELECT s.user_id, u.email, u.full_name, s.staff_role, s.created_at, u.disabled_at, s.password_set_at, s.must_change_password,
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
    const { email, full_name, staff_role, password } = StaffBody.parse(req.body ?? {});
    const u = (await db.query(
      `INSERT INTO users (email, full_name) VALUES ($1, $2) ON CONFLICT ((lower(email))) DO UPDATE SET full_name = coalesce(users.full_name, EXCLUDED.full_name)
       RETURNING id, deleted_at, (SELECT staff_role FROM staff_members WHERE user_id = users.id) AS current_role`, [email, full_name ?? null])).rows[0];
    if (u.deleted_at) return reply.status(409).send({ error: 'already_deleted' });
    if (u.id === a.userId && staff_role !== 'super_admin') return reply.status(409).send({ error: 'cannot_demote_self' });

    if (u.current_role) {
      // Already staff: a role change. Their password stays; it takes effect at the next sign-in.
      await db.query(`UPDATE staff_members SET staff_role = $2 WHERE user_id = $1`, [u.id, staff_role as StaffRole]);
      if (u.id !== a.userId) await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [u.id]);
      req.log.info({ staff: u.id, role: staff_role, by: a.userId }, 'staff role changed');
      return { user_id: u.id, email, staff_role, created: false };
    }
    const pw = chosenPassword(password, email);
    if ('error' in pw) return reply.status(400).send({ error: pw.error });
    await db.query(
      `INSERT INTO staff_members (user_id, staff_role, password_hash, password_set_at, password_set_by, must_change_password)
       VALUES ($1, $2, $3, now(), $4, true)`, [u.id, staff_role, await hashPassword(pw.password), a.userId]);
    req.log.info({ staff: u.id, role: staff_role, by: a.userId }, 'staff member added');
    // The temporary password is shown once, to the super admin who hands it over. Only its hash is kept.
    return { user_id: u.id, email, staff_role, created: true, ...(pw.generated ? { temporary_password: pw.password } : {}) };
  });

  app.post('/v1/admin/staff/:id/password', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isSuperAdmin(a)) return reply.status(403).send({ error: 'super_admin_only' });
    const { id } = Id.parse(req.params);
    // Your own password: change it from your account (needs the current one), not here.
    if (id === a.userId) return reply.status(409).send({ error: 'use_change_password' });
    const s = (await db.query(`SELECT u.email FROM staff_members s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`, [id])).rows[0];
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
