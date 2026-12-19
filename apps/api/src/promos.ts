import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { randomInt } from 'node:crypto';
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
 *   GET   /v1/admin/promos          single codes (with uses and the total given) and batches (summed)
 *   POST  /v1/admin/promos          create one code; without `code` the server picks a random unique one
 *   PATCH /v1/admin/promos/:id      edit or turn off
 *   POST  /v1/admin/promo-batches   make many random unique codes with one discount (e.g. 500, single-use)
 *   GET   /v1/admin/promo-batches/:id/codes[?format=csv]   the batch's codes, used or not (CSV to email one per person)
 *   PATCH /v1/admin/promo-batches/:id   turn the whole batch on/off, or change its end date
 *
 * The discount is worked out at the end of a ride paid in the app (PaymentsService.settleTrip):
 * percent or fixed amount, capped by the code's maximum, by TransPo's fee on the ride and by what
 * is charged. TransPo pays it out of its fee: the driver's pay never changes (Mr. Kozah 2026-12-18).
 * Cash and company-account rides don't use the code (it stays available).
 */

export interface PromoCode {
  id: string; code: string; description: string | null; kind: 'percent' | 'amount'; value: number;
  max_discount_cents: number | null; service_type: 'taxi' | 'parcel' | null; batch_id?: string | null;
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

/** Letters and digits that can't be mixed up when typed from an email (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const RANDOM_CODE_LENGTH = 8;

/** A random code: PREFIX-XXXXXXXX (or XXXXXXXX). 31^8 ≈ 850 billion, so codes can't be guessed. */
export function randomPromoCode(prefix = ''): string {
  let r = '';
  for (let i = 0; i < RANDOM_CODE_LENGTH; i++) r += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return prefix ? `${prefix}-${r}` : r;
}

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

const CodeField = z.string().transform(normalizeCode).pipe(z.string().regex(/^[A-Z0-9_-]{3,20}$/));
const PromoBody = z.object({
  /** Left out: the server picks a random unique code ("generate one now"). */
  code: CodeField.optional(),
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

/** A batch: the same discount on `count` new random codes. Each code is single-use unless max_uses says otherwise. */
const BatchBody = PromoBody.omit({ code: true, active: true }).extend({
  name: z.string().trim().min(1).max(80),
  count: z.number().int().min(1).max(5000),
  /** Optional start of every code, e.g. NOEL -> NOEL-7KQ2M9XA. */
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{0,8}$/).optional(),
});
export const MAX_BATCH = 5000;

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

const csvCell = (v: unknown) => {
  const t = v == null ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

type Setup = z.infer<typeof BatchBody> | z.infer<typeof PromoBody>;
const setupValues = (v: Setup) => [v.description ?? null, v.kind, v.value, v.max_discount_cents ?? null, v.service_type ?? null,
  v.starts_at ?? null, v.ends_at ?? null];

/**
 * Inserts `count` new random codes with one discount setup, retrying the rare code that is already
 * taken. Returns the codes made.
 */
async function insertRandomCodes(db: pg.Pool | pg.PoolClient, count: number, prefix: string, v: Setup, extra: {
  maxUses: number | null; perRider: number; active: boolean; batchId: string | null; userId: string;
}): Promise<string[]> {
  const made: string[] = [];
  for (let tries = 0; made.length < count && tries < 6; tries++) {
    const want = new Set<string>();
    while (want.size < count - made.length) want.add(randomPromoCode(prefix));
    const { rows } = await db.query(
      `INSERT INTO promo_codes (code, description, kind, value, max_discount_cents, service_type, starts_at, ends_at,
                                max_uses, per_rider_limit, active, created_by, batch_id)
       SELECT c, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13 FROM unnest($1::text[]) AS c
       ON CONFLICT (code) DO NOTHING RETURNING code`,
      [[...want], ...setupValues(v), extra.maxUses, extra.perRider, extra.active, extra.userId, extra.batchId]);
    made.push(...rows.map((r) => r.code as string));
  }
  if (made.length < count) throw new Error('promo_codes_exhausted');
  return made;
}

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
         FROM promo_codes p WHERE p.batch_id IS NULL ORDER BY p.active DESC, p.created_at DESC`);
    // A batch is one line: its discount (the same on every code), how many codes were used, the total given.
    const batches = (await db.query(
      `SELECT b.id, b.name, b.prefix, b.size, b.created_at,
              s.description, s.kind, s.value, s.max_discount_cents, s.service_type, s.starts_at, s.ends_at, s.max_uses, s.per_rider_limit,
              (SELECT bool_or(p.active) FROM promo_codes p WHERE p.batch_id = b.id) AS active,
              (SELECT count(DISTINCT p.id)::int FROM promo_codes p JOIN trips t ON ${USED_SQL} WHERE p.batch_id = b.id) AS used_codes,
              (SELECT COALESCE(SUM(t.promo_discount_cents), 0)::int FROM promo_codes p JOIN trips t ON t.promo_code_id = p.id
                WHERE p.batch_id = b.id AND t.status = 'completed') AS given_cents
         FROM promo_batches b
         JOIN LATERAL (SELECT * FROM promo_codes p WHERE p.batch_id = b.id LIMIT 1) s ON TRUE
        ORDER BY b.created_at DESC`)).rows;
    return { promos: rows, batches };
  });

  app.post('/v1/admin/promos', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const b = PromoBody.safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_promo', detail: b.error.issues[0]?.message });
    const v = b.data;
    if (v.kind === 'percent' && v.value > 100) return reply.status(400).send({ error: 'invalid_promo', detail: 'percent_over_100' });
    if (!v.code) {
      // "Generate one now": a random unique code, single-use unless the admin set otherwise.
      const [code] = await insertRandomCodes(db, 1, '', v, {
        maxUses: v.max_uses ?? 1, perRider: v.per_rider_limit ?? 1, active: v.active ?? true, batchId: null, userId: req.auth!.userId });
      const row = (await db.query(`SELECT * FROM promo_codes WHERE code = $1`, [code])).rows[0];
      return reply.status(201).send({ ...row, uses: 0, given_cents: 0 });
    }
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

  app.post('/v1/admin/promo-batches', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const b = BatchBody.safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_promo', detail: b.error.issues[0]?.message });
    const v = b.data;
    if (v.kind === 'percent' && v.value > 100) return reply.status(400).send({ error: 'invalid_promo', detail: 'percent_over_100' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const batch = (await client.query(
        `INSERT INTO promo_batches (name, prefix, size, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
        [v.name, v.prefix || null, v.count, req.auth!.userId])).rows[0];
      const codes = await insertRandomCodes(client, v.count, v.prefix ?? '', v, {
        maxUses: v.max_uses ?? 1, perRider: v.per_rider_limit ?? 1, active: true, batchId: batch.id, userId: req.auth!.userId });
      await client.query('COMMIT');
      return reply.status(201).send({ batch, codes });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { client.release(); }
  });

  app.get('/v1/admin/promo-batches/:id/codes', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { format } = z.object({ format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    const batch = (await db.query(`SELECT * FROM promo_batches WHERE id = $1`, [id])).rows[0];
    if (!batch) return reply.status(404).send({ error: 'promo_batch_not_found' });
    const { rows } = await db.query(
      `SELECT p.code, p.kind, p.value, p.max_discount_cents, p.service_type, p.ends_at, p.active,
              (SELECT count(*)::int FROM trips t WHERE ${USED_SQL}) AS uses
         FROM promo_codes p WHERE p.batch_id = $1 ORDER BY p.code`, [id]);
    if (format === 'csv') {
      const head = ['code', 'discount', 'max_discount', 'service', 'ends', 'used', 'active'];
      const lines = rows.map((r) => [r.code,
        r.kind === 'percent' ? `${r.value}%` : `$${(r.value / 100).toFixed(2)}`,
        r.max_discount_cents ? `$${(r.max_discount_cents / 100).toFixed(2)}` : '',
        r.service_type === 'taxi' ? 'taxi' : r.service_type === 'parcel' ? 'delivery' : 'taxi+delivery',
        r.ends_at ? new Date(r.ends_at).toISOString().slice(0, 10) : '', r.uses > 0 ? 'yes' : 'no', r.active ? 'yes' : 'no'].map(csvCell).join(','));
      const name = `promo-${batch.name.replace(/[^\w-]+/g, '-').toLowerCase()}.csv`;
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`)
        .send([head.join(','), ...lines].join('\n') + '\n');
    }
    return { batch, codes: rows };
  });

  app.patch('/v1/admin/promo-batches/:id', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ active: z.boolean().optional(), ends_at: z.string().datetime({ offset: true }).nullish() }).safeParse(req.body);
    if (!b.success || (b.data.active === undefined && b.data.ends_at === undefined)) return reply.status(400).send({ error: 'nothing_to_change' });
    const set = Object.entries(b.data).filter(([, v]) => v !== undefined);
    const { rowCount } = await db.query(
      `UPDATE promo_codes SET ${set.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE batch_id = $1`,
      [id, ...set.map(([, v]) => v)]);
    if (!rowCount) return reply.status(404).send({ error: 'promo_batch_not_found' });
    return { id, updated: rowCount, ...b.data };
  });
}
