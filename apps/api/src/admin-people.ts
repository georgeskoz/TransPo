import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireRole } from './auth';
import { vehicleView } from './quebec/routes';

/**
 * Staff tools about people (behind the /v1/admin/ staff check in routes.ts):
 *   GET    /v1/admin/drivers/:id          one driver: account, documents, car, trips and money (30 days)
 *   POST   /v1/admin/users/:id/disable    blocks sign-in and ends every session (reason kept in the log)
 *   POST   /v1/admin/users/:id/enable     lets the person sign in again
 *   GET    /v1/admin/staff                who can open the portal
 *   POST   /v1/admin/staff                { email, staff_role } adds or changes a staff member (admins only)
 *   DELETE /v1/admin/staff/:userId        removes portal access and signs them out (admins only)
 *
 * Reviewers can look but not change staff or accounts: those need staff_role 'admin'.
 */

const Id = z.object({ id: z.string().uuid() });
const Reason = z.object({ reason: z.string().trim().min(3).max(500) });
const StaffBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), staff_role: z.enum(['admin', 'reviewer']).default('reviewer') });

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
    if (a.staffRole !== 'admin') return reply.status(403).send({ error: 'admin_only' });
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
      `SELECT s.user_id, u.email, u.full_name, s.staff_role, s.created_at, u.disabled_at,
              (SELECT max(last_used_at) FROM auth_sessions a WHERE a.user_id = s.user_id AND a.app_role = 'admin') AS last_seen_at
         FROM staff_members s JOIN users u ON u.id = s.user_id ORDER BY s.created_at`);
    return rows;
  });

  app.post('/v1/admin/staff', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (a.staffRole !== 'admin') return reply.status(403).send({ error: 'admin_only' });
    const { email, staff_role } = StaffBody.parse(req.body ?? {});
    const u = (await db.query(
      `INSERT INTO users (email) VALUES ($1) ON CONFLICT ((lower(email))) DO UPDATE SET email = users.email RETURNING id, deleted_at`, [email])).rows[0];
    if (u.deleted_at) return reply.status(409).send({ error: 'already_deleted' });
    if (u.id === a.userId && staff_role !== 'admin') return reply.status(409).send({ error: 'cannot_demote_self' });
    await db.query(
      `INSERT INTO staff_members (user_id, staff_role) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET staff_role = $2`, [u.id, staff_role]);
    // A role change takes effect at the next sign-in: end their portal sessions now.
    if (u.id !== a.userId) await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [u.id]);
    req.log.info({ staff: u.id, role: staff_role, by: a.userId }, 'staff member added');
    return { user_id: u.id, email, staff_role };
  });

  app.delete('/v1/admin/staff/:id', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (a.staffRole !== 'admin') return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    if (id === a.userId) return reply.status(409).send({ error: 'cannot_remove_self' });
    const r = await db.query(`DELETE FROM staff_members WHERE user_id = $1`, [id]);
    if (!r.rowCount) return reply.status(404).send({ error: 'not_staff' });
    await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND app_role = 'admin' AND revoked_at IS NULL`, [id]);
    req.log.info({ staff: id, by: a.userId }, 'staff member removed');
    return { ok: true };
  });
}
