import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { csv, dollars } from '@transpo/pricing';
import { isAdminStaff, requireRole } from './auth';

/**
 * Business accounts: an office (hotel, clinic, company) orders taxis for its employees or customers
 * and is billed once a month instead of paying by card at booking.
 *
 * Rider app (a member of the account):
 *   GET  /v1/business/me                                   the company accounts I can bill rides to
 *   POST /v1/trips with bill_to: { business_id, reference } books on the account (see routes.ts)
 *
 * Admin portal (page /business; admins create and edit, finance reads):
 *   GET   /v1/admin/business-accounts                      list, with this month's spend
 *   POST  /v1/admin/business-accounts                      create
 *   GET   /v1/admin/business-accounts/:id                  one account with its members
 *   PATCH /v1/admin/business-accounts/:id                  edit (name, billing, limit, reference rule, active)
 *   POST  /v1/admin/business-accounts/:id/members          add a rider by phone or email
 *   DELETE /v1/admin/business-accounts/:id/members/:user   remove one
 *   GET   /v1/admin/business-accounts/:id/invoice?month=2026-12[&format=csv]   the month's rides and totals
 *
 * Invoiced rides: no card hold and no in-app tip; the taxi fare is still the meter, settled at
 * drop-off (PaymentsService.settleInvoice) with GST/QST, and the driver's share (fare less TransPo's
 * 25 % fee) is kept on the trip (invoice_driver_cents) as owed to the driver.
 */
const TZ = 'America/Toronto';
const MONTH = /^\d{4}-\d{2}$/;

export const BillTo = z.object({
  business_id: z.string().uuid(),
  /** Cost centre, room number, purchase order... printed on the invoice line. */
  reference: z.string().trim().max(100).optional(),
});
export const Passenger = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(30).optional(),
});

const AccountBody = z.object({
  name: z.string().trim().min(1).max(200),
  billing_email: z.string().trim().email().max(200),
  billing_address: z.string().trim().max(500).nullish(),
  gst_number: z.string().trim().max(40).nullish(),
  qst_number: z.string().trim().max(40).nullish(),
  monthly_limit_cents: z.number().int().positive().max(100_000_000).nullish(),
  require_reference: z.boolean().optional(),
  active: z.boolean().optional(),
  notes: z.string().trim().max(2000).nullish(),
});

/** Start of the current local month and of the month given (YYYY-MM), as SQL expressions on $n. */
const monthStart = (p: string) => `(${p}::date::timestamp AT TIME ZONE '${TZ}')`;
const monthEnd = (p: string) => `((${p}::date + interval '1 month')::timestamp AT TIME ZONE '${TZ}')`;
const SPEND_SQL = (acct: string) => `(SELECT COALESCE(SUM(COALESCE(t.charged_cents, t.total_cents)), 0)::int FROM trips t
   WHERE t.business_account_id = ${acct} AND t.status NOT IN ('cancelled', 'unfulfilled')
     AND t.requested_at >= date_trunc('month', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`;

export type BusinessCheck =
  | { ok: true; account: { id: string; name: string }; reference: string | null }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * May this rider book on the company account? Checks membership, that the account is on, the
 * reference rule and the monthly limit (this month's rides plus this estimate).
 */
export async function checkBusinessBooking(db: pg.Pool, userId: string, billTo: z.infer<typeof BillTo>, estimateCents: number): Promise<BusinessCheck> {
  const a = (await db.query(
    `SELECT a.id, a.name, a.active, a.require_reference, a.monthly_limit_cents, ${SPEND_SQL('a.id')} AS spent_cents
       FROM business_accounts a JOIN business_members m ON m.business_account_id = a.id AND m.user_id = $2
      WHERE a.id = $1`, [billTo.business_id, userId])).rows[0];
  if (!a) return { ok: false, status: 403, body: { error: 'not_a_business_member' } };
  if (!a.active) return { ok: false, status: 403, body: { error: 'business_account_inactive' } };
  const reference = billTo.reference || null;
  if (a.require_reference && !reference) return { ok: false, status: 400, body: { error: 'business_reference_required' } };
  if (a.monthly_limit_cents != null && a.spent_cents + estimateCents > a.monthly_limit_cents) {
    return { ok: false, status: 402, body: { error: 'business_limit_reached', limit_cents: a.monthly_limit_cents, spent_cents: a.spent_cents } };
  }
  return { ok: true, account: { id: a.id, name: a.name }, reference };
}

export interface InvoiceLine {
  trip_id: string; completed_at: string; reference: string | null; passenger: string | null; booked_by: string | null;
  pickup_address: string | null; dropoff_address: string | null; service_type: string;
  fare_cents: number; fees_cents: number; gst_cents: number; qst_cents: number; hst_cents: number; total_cents: number;
}

/** Pre-tax fare, regulatory fees and taxes of a priced quote ({fare_cents, fees[], taxes[]}). */
export function invoiceAmounts(q: any, charged: number | null): Omit<InvoiceLine, 'trip_id' | 'completed_at' | 'reference' | 'passenger' | 'booked_by' | 'pickup_address' | 'dropoff_address' | 'service_type'> {
  const tax = (code: string) => (Array.isArray(q?.taxes) ? q.taxes : []).filter((t: any) => t.code === code).reduce((s: number, t: any) => s + (t.amount_cents ?? 0), 0);
  const fees = (Array.isArray(q?.fees) ? q.fees : []).reduce((s: number, f: any) => s + (f.amount_cents ?? 0), 0);
  return {
    fare_cents: q?.fare_cents ?? 0, fees_cents: fees, gst_cents: tax('GST'), qst_cents: tax('QST'), hst_cents: tax('HST'),
    total_cents: charged ?? q?.total_cents ?? 0,
  };
}

export function invoiceCsv(lines: InvoiceLine[]): string {
  const head = ['date', 'reference', 'passenger', 'booked_by', 'pickup', 'dropoff', 'service', 'fare', 'fees', 'gst', 'qst', 'hst', 'total', 'trip_id'];
  const rows = lines.map((l) => [l.completed_at.slice(0, 10), l.reference ?? '', l.passenger ?? '', l.booked_by ?? '', l.pickup_address ?? '', l.dropoff_address ?? '',
    l.service_type, dollars(l.fare_cents), dollars(l.fees_cents), dollars(l.gst_cents), dollars(l.qst_cents), dollars(l.hst_cents), dollars(l.total_cents), l.trip_id]);
  return csv([head, ...rows]);
}

export function registerBusiness(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;
  const adminOnly = (req: { auth?: { staffRole?: any } }, reply: FastifyReply) => {
    if (!isAdminStaff({ staffRole: req.auth?.staffRole })) { reply.status(403).send({ error: 'role_not_allowed' }); return false; }
    return true;
  };
  const Id = z.object({ id: z.string().uuid() });

  // ------------------------------------------------------------------ rider app
  app.get('/v1/business/me', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { rows } = await db.query(
      `SELECT a.id, a.name, a.require_reference FROM business_accounts a JOIN business_members m ON m.business_account_id = a.id
        WHERE m.user_id = $1 AND a.active ORDER BY a.name`, [me.userId]);
    return { accounts: rows };
  });

  // ------------------------------------------------------------------ admin portal
  app.get('/v1/admin/business-accounts', async () => {
    const { rows } = await db.query(
      `SELECT a.*, (SELECT count(*)::int FROM business_members m WHERE m.business_account_id = a.id) AS members,
              ${SPEND_SQL('a.id')} AS month_spent_cents
         FROM business_accounts a ORDER BY a.active DESC, a.name`);
    return { accounts: rows };
  });

  app.post('/v1/admin/business-accounts', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const b = AccountBody.safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_business_account', detail: b.error.issues[0]?.message });
    const v = b.data;
    const { rows } = await db.query(
      `INSERT INTO business_accounts (name, billing_email, billing_address, gst_number, qst_number, monthly_limit_cents, require_reference, active, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [v.name, v.billing_email, v.billing_address ?? null, v.gst_number ?? null, v.qst_number ?? null, v.monthly_limit_cents ?? null,
        v.require_reference ?? false, v.active ?? true, v.notes ?? null, req.auth!.userId]);
    return reply.status(201).send(rows[0]);
  });

  app.get('/v1/admin/business-accounts/:id', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const a = (await db.query(`SELECT a.*, ${SPEND_SQL('a.id')} AS month_spent_cents FROM business_accounts a WHERE a.id = $1`, [id])).rows[0];
    if (!a) return reply.status(404).send({ error: 'business_account_not_found' });
    const members = (await db.query(
      `SELECT u.id AS user_id, u.full_name, u.phone_e164 AS phone, u.email, m.created_at
         FROM business_members m JOIN users u ON u.id = m.user_id WHERE m.business_account_id = $1 ORDER BY m.created_at`, [id])).rows;
    return { ...a, members_list: members };
  });

  app.patch('/v1/admin/business-accounts/:id', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const { id } = Id.parse(req.params);
    const b = AccountBody.partial().safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'invalid_business_account', detail: b.error.issues[0]?.message });
    const set = Object.entries(b.data).filter(([, v]) => v !== undefined);
    if (!set.length) return reply.status(400).send({ error: 'nothing_to_change' });
    const { rows } = await db.query(
      `UPDATE business_accounts SET ${set.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, ...set.map(([, v]) => v)]);
    return rows[0] ?? reply.status(404).send({ error: 'business_account_not_found' });
  });

  app.post('/v1/admin/business-accounts/:id/members', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const { id } = Id.parse(req.params);
    const b = z.object({ phone: z.string().trim().max(30).optional(), email: z.string().trim().email().optional() })
      .refine((x) => x.phone || x.email).safeParse(req.body);
    if (!b.success) return reply.status(400).send({ error: 'phone_or_email_required' });
    const phone = b.data.phone ? b.data.phone.replace(/[^\d+]/g, '') : null;
    const e164 = phone ? (phone.startsWith('+') ? phone : phone.length === 10 ? `+1${phone}` : `+${phone}`) : null;
    const u = (await db.query(
      `SELECT id, full_name FROM users WHERE ($1::text IS NOT NULL AND phone_e164 = $1) OR ($2::text IS NOT NULL AND lower(email) = lower($2)) LIMIT 1`,
      [e164, b.data.email ?? null])).rows[0];
    // The person signs up in the rider app first; then staff link the account.
    if (!u) return reply.status(404).send({ error: 'user_not_found' });
    const a = (await db.query(`SELECT 1 FROM business_accounts WHERE id = $1`, [id])).rows[0];
    if (!a) return reply.status(404).send({ error: 'business_account_not_found' });
    await db.query(`INSERT INTO business_members (business_account_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, u.id, req.auth!.userId]);
    return reply.status(201).send({ user_id: u.id, full_name: u.full_name });
  });

  app.delete('/v1/admin/business-accounts/:id/members/:user', async (req, reply) => {
    if (!adminOnly(req, reply)) return reply;
    const p = z.object({ id: z.string().uuid(), user: z.string().uuid() }).parse(req.params);
    await db.query(`DELETE FROM business_members WHERE business_account_id = $1 AND user_id = $2`, [p.id, p.user]);
    return reply.status(204).send();
  });

  app.get('/v1/admin/business-accounts/:id/invoice', async (req, reply) => {
    const { id } = Id.parse(req.params);
    const q = z.object({ month: z.string().regex(MONTH), format: z.enum(['json', 'csv']).default('json') }).safeParse(req.query);
    if (!q.success) return reply.status(400).send({ error: 'invalid_month', detail: 'month must look like 2026-12' });
    const a = (await db.query(`SELECT * FROM business_accounts WHERE id = $1`, [id])).rows[0];
    if (!a) return reply.status(404).send({ error: 'business_account_not_found' });
    const first = `${q.data.month}-01`;
    const { rows } = await db.query(
      `SELECT t.id, t.completed_at, t.business_reference, t.passenger_name, t.service_type, t.pickup_address, t.dropoff_address,
              t.charged_cents, COALESCE(t.final_quote, t.quote) AS q, t.invoice_driver_cents, u.full_name AS booked_by
         FROM trips t JOIN users u ON u.id = t.customer_id
        WHERE t.business_account_id = $1 AND t.status = 'completed'
          AND t.completed_at >= ${monthStart('$2')} AND t.completed_at < ${monthEnd('$2')}
        ORDER BY t.completed_at`, [id, first]);
    const lines: InvoiceLine[] = rows.map((r) => ({
      trip_id: r.id, completed_at: new Date(r.completed_at).toISOString(), reference: r.business_reference,
      passenger: r.passenger_name ?? r.booked_by, booked_by: r.booked_by, pickup_address: r.pickup_address, dropoff_address: r.dropoff_address,
      service_type: r.service_type, ...invoiceAmounts(r.q, r.charged_cents),
    }));
    if (q.data.format === 'csv') {
      const name = `invoice-${a.name.replace(/[^\w-]+/g, '-').toLowerCase()}-${q.data.month}.csv`;
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).send(invoiceCsv(lines));
    }
    const sum = (k: keyof InvoiceLine) => lines.reduce((s, l) => s + (l[k] as number), 0);
    return {
      account: { id: a.id, name: a.name, billing_email: a.billing_email, billing_address: a.billing_address, gst_number: a.gst_number, qst_number: a.qst_number },
      month: q.data.month, lines,
      totals: {
        rides: lines.length, fare_cents: sum('fare_cents'), fees_cents: sum('fees_cents'), gst_cents: sum('gst_cents'), qst_cents: sum('qst_cents'),
        hst_cents: sum('hst_cents'), total_cents: sum('total_cents'),
        driver_share_cents: rows.reduce((s, r) => s + (r.invoice_driver_cents ?? 0), 0),
      },
    };
  });
}
