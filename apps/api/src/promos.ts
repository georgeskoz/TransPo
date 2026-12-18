import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, requireRole } from './auth';

/**
 * Promo codes. Admins make them in the portal; riders type one at booking.
 *
 * Rider app:
 *   POST /v1/promos/check  { code, service_type, total_cents?, fee_cents? }   is the code good, and about how much off
 *   POST /v1/trips with promo_code: the code is checked again and kept on the trip (routes.ts)
 *
 * Admin portal (page /promos; admins create and edit, other staff read):
 *   GET   /v1/admin/promos          every code, with uses and the total given
 *   POST  /v1/admin/promos          create
 *   PATCH /v1/admin/promos/:id      edit or turn off
 *
 * The discount is worked out at the end of a ride paid in the app (PaymentsService.settleTrip):
 * percent or fixed amount, capped by the code's maximum, by TransPo's fee on the ride and by what
 * is charged. TransPo pays it out of its fee: the driver's pay never changes (Mr. Kozah 2026-12-18).
 * Cash and company-account rides don't use the code (it stays available).
 */

export interface PromoCode {
  id: string; code: string; description: string | null; kind: 'percent' | 'amount'; value: number;
  max_discount_cents: number | null; service_type: 'taxi' | 'parcel' | null;
  starts_at: Date | null; ends_at: Date | null; max_uses: number | null; per_rider_limit: number; active: boolean;
}

/** The discount for a ride: never more than the code's cap, TransPo's fee on the ride, or the amount charged. */
export function promoDiscount(p: Pick<PromoCode, 'kind' | 'value' | 'max_discount_cents'>, totalCents: number, platformFeeCents: number): number {
  const raw = p.kind === 'percent' ? Math.round((totalCents * p.value) / 100) : p.value;
  return Math.max(0, Math.min(raw, p.max_discount_cents ?? Infinity, platformFeeCents, totalCents));
}

/** Rides that count as a use: still on, or completed with a discount (a cash ride gives the code back). */
const USED_SQL = `t.promo_code_id = p.id AND t.status NOT IN ('cancelled', 'unfulfilled')
  AND NOT (t.status = 'completed' AND COALESCE(t.promo_discount_cents, 0) = 0)`;

export const normalizeCode = (c: string) => c.trim().toUpperCase().replace(/\s+/g, '');

export type PromoCheck = { ok: true; promo: PromoCode } | { ok: false; status: number; error: string };

/** May this rider use the code on this kind of ride now? */
export async function checkPromo(db: pg.Pool | pg.PoolClient, userId: string, rawCode: string, serviceType: 'taxi' | 'parcel'): Promise<PromoCheck> {
  const code = normalizeCode(rawCode);
  const p = (await db.query(
    `SELECT p.*,
            (SELECT count(*)::int FROM trips t WHERE ${USED_SQL}) AS uses,
            (SELECT count(*)::int FROM trips t WHERE ${USED_SQL} AND t.customer_id = $2) AS my_uses
       FROM promo_codes p WHERE p.code = $1`, [code, userId])).rows[0];
  if (!p) return { ok: false, status: 404, error: 'promo_not_found' };
  const now = Date.now();
  if (!p.active) return { ok: false, status: 409, error: 'promo_inactive' };
  if (p.starts_at && new Date(p.starts_at).getTime() > now) return { ok: false, status: 409, error: 'promo_not_started' };
  if (p.ends_at && new Date(p.ends_at).getTime() <= now) return { ok: false, status: 409, error: 'promo_expired' };
  if (p.service_type && p.service_type !== serviceType) return { ok: false, status: 409, error: 'promo_wrong_service' };
  if (p.max_uses != null && p.uses >= p.max_uses) return { ok: false, status: 409, error: 'promo_used_up' };
  if (p.my_uses >= p.per_rider_limit) return { ok: false, status: 409, error: 'promo_already_used' };
  return { ok: true, promo: p };
}

const PromoBody = z.object({
  code: z.string().transform(normalizeCode).pipe(z.string().regex(/^[A-Z0-9_-]{3,20}$/)),
  description: z.string().trim().max(200).nullish(),
  kind: z.enum(['percent', 'amount']),
  /** Percent: 1-100. Amount: cents. */
  value: z.number().int().positive().max(100_000),
  max_discount_cents: z.number().int().positive().max(100_000).nullish(),
  service_type: z.enum(['taxi', 'parcel']).nullish(),
  starts_at: z.string().datetime({ offset: true }).nullish(),
  ends_at: z.string().datetime({ offset: true }).nullish(),
  max_uses: z.number().int().positive().max(1_000_000).nullish(),
  per_rider_limit: z.number().int().positive().max(1000).optional(),
  active: z.boolean().optional(),
});

const CheckBody = z.object({
  code: z.string().min(1).max(40),
  service_type: z.enum(['taxi', 'parcel']).default('taxi'),
  /** The estimate's total and TransPo's fee on it, for "about how much off". */
  total_cents: z.number().int().nonnegative().optional(),
  fee_cents: z.number().int().nonnegative().optional(),
});

/** What a rider sees about a code (not the usage numbers). */
const publicPromo = (p: PromoCode) => ({
  code: p.code, description: p.description, kind: p.kind, value: p.value, max_discount_cents: p.max_discount_cents,
  service_type: p.service_type, ends_at: p.ends_at,
});

export function registerPromos(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;
  const adminOnly = (req: { auth?: { staffRole?: any } }, reply: FastifyReply) => {
    if (!isAdminStaff({ staffRole: req.auth?.staffRole })) { reply.status(403).send({ error: 'role_not_allowed' }); return false; }
    return true;
  };

  app.post('/v1/promos/check', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const b = CheckBody.safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_promo_code' });
    const c = await checkPromo(db, me.userId, b.data.code, b.data.service_type);
    if (!c.ok) return reply.status(c.status).send({ error: c.error });
    const est = b.data.total_cents != null && b.data.fee_cents != null ? promoDiscount(c.promo, b.data.total_cents, b.data.fee_cents) : null;
    return { ...publicPromo(c.promo), estimated_discount_cents: est };
  });

  app.get('/v1/admin/promos', async () => {
    const { rows } = await db.query(
      `SELECT p.*, (SELECT count(*)::int FROM trips t WHERE ${USED_SQL}) AS uses,
              (SELECT COALESCE(SUM(t.promo_discount_cents), 0)::int FROM trips t WHERE t.promo_code_id = p.id AND t.status = 'completed') AS given_cents
         FROM promo_codes p ORDER BY p.active DESC, p.created_at DESC`);
    return { promos: rows };
  });

  app.post('/v1/admin/promos', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const b = PromoBody.safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_promo', detail: b.error.issues[0]?.message });
    const v = b.data;
    if (v.kind === 'percent' && v.value > 100) return reply.status(400).send({ error: 'invalid_promo', detail: 'percent_over_100' });
    try {
      const { rows } = await db.query(
        `INSERT INTO promo_codes (code, description, kind, value, max_discount_cents, service_type, starts_at, ends_at, max_uses, per_rider_limit, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [v.code, v.description ?? null, v.kind, v.value, v.max_discount_cents ?? null, v.service_type ?? null,
          v.starts_at ?? null, v.ends_at ?? null, v.max_uses ?? null, v.per_rider_limit ?? 1, v.active ?? true, req.auth!.userId]);
      return reply.status(201).send({ ...rows[0], uses: 0, given_cents: 0 });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return reply.status(409).send({ error: 'promo_code_taken' });
      throw e;
    }
  });

  app.patch('/v1/admin/promos/:id', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    // The code itself and its kind don't change once riders may have it: make a new code instead.
    const b = PromoBody.omit({ code: true, kind: true }).partial().safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_promo', detail: b.error.issues[0]?.message });
    const set = Object.entries(b.data).filter(([, v]) => v !== undefined);
    if (!set.length) return reply.status(400).send({ error: 'nothing_to_change' });
    try {
      const { rows } = await db.query(
        `UPDATE promo_codes SET ${set.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, ...set.map(([, v]) => v)]);
      return rows[0] ?? reply.status(404).send({ error: 'promo_not_found' });
    } catch (e) {
      if ((e as { code?: string }).code === '23514') return reply.status(400).send({ error: 'invalid_promo', detail: 'percent_over_100' });
      throw e;
    }
  });
}
