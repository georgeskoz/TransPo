import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth, requireDriver, requireRole } from '../auth';
import { paidSql, splitSql } from '../driver-earnings';
import { FakeGateway } from './fake-gateway';
import { GatewayError } from './gateway';
import { PaymentError, type PaymentsService } from './service';

const uuid = z.string().uuid();
/** ?account=taxi|parcel (or { account } in a body): which Stripe account. Omitted = the main (taxi) one. */
const AccountQ = z.object({ account: z.enum(['taxi', 'parcel']).optional() });
const accountOf = (req: { query: unknown; body?: unknown }) =>
  AccountQ.parse({ ...(req.body && typeof req.body === 'object' ? req.body : {}), ...(req.query as object) }).account;
const TaxNumbers = z.object({
  // CRA business number + program: 123456789RT0001
  gst_hst_number: z.string().regex(/^\d{9}\s?RT\s?\d{4}$/i).nullable().optional(),
  // Revenu Québec: 1234567890TQ0001
  qst_number: z.string().regex(/^\d{10}\s?TQ\s?\d{4}$/i).nullable().optional(),
});

/** Rider cards, trip payment confirmation, tips, receipts, driver payouts, staff refunds, webhooks. */
export function registerPayments(app: FastifyInstance, deps: { db: pg.Pool; payments: PaymentsService | null; onAuthorized: (tripId: string) => void }) {
  const { db } = deps;

  app.get('/v1/payments/config', async () => ({
    enabled: !!deps.payments,
    provider: deps.payments?.gateway.name ?? null,
    publishable_key: deps.payments?.gateway.publishableKey ?? null,
    /** One entry per Stripe account: taxi rides and parcel deliveries can be paid through separate accounts. */
    accounts: deps.payments?.accountInfo() ?? [],
  }));

  /** Staff (admin Paramètres): which Stripe account takes which service, and whether its webhooks are set. Never a key. */
  app.get('/v1/admin/payments/accounts', async () => ({
    enabled: !!deps.payments,
    accounts: deps.payments ? await deps.payments.accountsForStaff() : [],
  }));

  /**
   * Driver: what they earned, taxi rides and deliveries apart (they can be paid from two separate Stripe
   * accounts). For today, this week (from Monday) and this month, Ottawa/Gatineau time: completed trips,
   * card earnings (transfers to the driver, tips included) and cash collected; plus all-time sent and held.
   * Works with payments off too (cash only).
   */
  app.get('/v1/drivers/me/earnings', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const d = (await db.query(`SELECT driver_class FROM drivers WHERE id = $1`, [me.driverId])).rows[0];
    const { rows } = await db.query(
      `WITH z AS (SELECT (now() AT TIME ZONE 'America/Toronto') AS local),
            b AS (SELECT date_trunc('day', local) AT TIME ZONE 'America/Toronto' AS day,
                         date_trunc('week', local) AT TIME ZONE 'America/Toronto' AS week,
                         date_trunc('month', local) AT TIME ZONE 'America/Toronto' AS month FROM z),
            t AS (SELECT tr.service_type, tr.completed_at,
                         CASE WHEN tr.payment_method = 'cash' THEN COALESCE(tr.cash_collected_cents, 0) ELSE 0 END AS cash,
                         (SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x
                           WHERE x.trip_id = tr.id AND x.driver_id = $1 AND x.status <> 'failed') AS card
                    FROM trips tr, b
                   WHERE tr.driver_id = $1 AND tr.status = 'completed' AND tr.completed_at >= LEAST(b.week, b.month))
       SELECT s.service,
              count(t.*) FILTER (WHERE t.completed_at >= b.day)::int AS today_trips,
              COALESCE(sum(t.card) FILTER (WHERE t.completed_at >= b.day), 0)::int AS today_card,
              COALESCE(sum(t.cash) FILTER (WHERE t.completed_at >= b.day), 0)::int AS today_cash,
              count(t.*) FILTER (WHERE t.completed_at >= b.week)::int AS week_trips,
              COALESCE(sum(t.card) FILTER (WHERE t.completed_at >= b.week), 0)::int AS week_card,
              COALESCE(sum(t.cash) FILTER (WHERE t.completed_at >= b.week), 0)::int AS week_cash,
              count(t.*) FILTER (WHERE t.completed_at >= b.month)::int AS month_trips,
              COALESCE(sum(t.card) FILTER (WHERE t.completed_at >= b.month), 0)::int AS month_card,
              COALESCE(sum(t.cash) FILTER (WHERE t.completed_at >= b.month), 0)::int AS month_cash,
              (SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x JOIN trips y ON y.id = x.trip_id
                WHERE x.driver_id = $1 AND x.status = 'sent' AND y.service_type = s.service)::int AS sent_cents,
              (SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x JOIN trips y ON y.id = x.trip_id
                WHERE x.driver_id = $1 AND x.status = 'held' AND y.service_type = s.service)::int AS held_cents
         FROM (VALUES ('taxi'), ('parcel')) s(service) CROSS JOIN b
         LEFT JOIN t ON t.service_type = s.service
        GROUP BY s.service, b.day, b.week, b.month`, [me.driverId]);
    const p = deps.payments;
    const info = p?.accountInfo() ?? [];
    const period = (r: Record<string, number>, k: string) => ({ trips: r[`${k}_trips`]!, card_cents: r[`${k}_card`]!, cash_cents: r[`${k}_cash`]! });
    const services = (['taxi', 'parcel'] as const)
      // Delivery-only couriers have no taxi part, unless old taxi trips exist.
      .map((service) => rows.find((r) => r.service === service)!)
      .filter((r) => r.service === 'parcel' || d?.driver_class !== 'delivery_only' || r.month_trips > 0 || r.sent_cents > 0 || r.held_cents > 0)
      .map((r) => {
        const account = p ? p.accountFor(r.service) : null;
        return {
          service: r.service as 'taxi' | 'parcel',
          /** The Stripe account this service is paid from (null: payments off). */
          stripe_account: account,
          account_label: info.find((a) => a.key === account)?.label ?? null,
          today: period(r, 'today'), week: period(r, 'week'), month: period(r, 'month'),
          sent_cents: r.sent_cents, held_cents: r.held_cents,
        };
      });
    // Hours online (any working mode) and what customers paid split into driver / TransPo fee / taxes / other.
    const extra = (await db.query(
      `WITH z AS (SELECT (now() AT TIME ZONE 'America/Toronto') AS local),
            b AS (SELECT date_trunc('day', local) AT TIME ZONE 'America/Toronto' AS day,
                         date_trunc('week', local) AT TIME ZONE 'America/Toronto' AS week,
                         date_trunc('month', local) AT TIME ZONE 'America/Toronto' AS month FROM z),
            p AS (SELECT 'today' AS k, day AS since FROM b UNION ALL SELECT 'week', week FROM b UNION ALL SELECT 'month', month FROM b)
       SELECT p.k,
              (SELECT COALESCE(sum(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(s.ended_at, now()) - GREATEST(s.started_at, p.since))))), 0)::int
                 FROM driver_online_sessions s WHERE s.driver_id = $1 AND COALESCE(s.ended_at, now()) > p.since) AS online_seconds,
              COALESCE(sum(q.customer_cents), 0)::int AS customer_cents, COALESCE(sum(q.driver_cents), 0)::int AS driver_cents,
              COALESCE(sum(q.fee_cents), 0)::int AS fee_cents, COALESCE(sum(q.tax_cents), 0)::int AS tax_cents
         FROM p
         LEFT JOIN LATERAL (SELECT ${splitSql('t')} FROM trips t
                             WHERE t.driver_id = $1 AND t.status = 'completed' AND t.completed_at >= p.since
                               AND COALESCE(t.final_quote, t.quote) IS NOT NULL) q ON true
        GROUP BY p.k, p.since`, [me.driverId])).rows;
    const pick = (k: string) => {
      const r = extra.find((x) => x.k === k) ?? { online_seconds: 0, customer_cents: 0, driver_cents: 0, fee_cents: 0, tax_cents: 0 };
      return {
        online_seconds: r.online_seconds,
        fare_breakdown: {
          customer_cents: r.customer_cents, driver_cents: r.driver_cents, fee_cents: r.fee_cents, tax_cents: r.tax_cents,
          other_cents: Math.max(0, r.customer_cents - r.driver_cents - r.fee_cents - r.tax_cents),
        },
      };
    };
    return { separate_accounts: info.length > 1, services, totals: { today: pick('today'), week: pick('week'), month: pick('month') } };
  });

  /**
   * Driver Earnings tab: the last 7 days day by day (for the bar chart, Ottawa/Gatineau time) and the
   * latest finished trips with what each one paid the driver. Works with payments off too (cash only).
   */
  app.get('/v1/drivers/me/trips', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const { limit, before } = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.string().datetime({ offset: true }).optional() }).parse(req.query);
    const trips = (await db.query(
      `SELECT tr.id, tr.service_type, tr.status, COALESCE(tr.completed_at, tr.cancelled_at, tr.requested_at) AS ended_at,
              tr.pickup_address, tr.dropoff_address, tr.distance_m, tr.tip_cents + ${paidSql('tr').lateTip} AS tip_cents, tr.payment_method,
              ${paidSql('tr').invoice} AS invoice_cents, ${paidSql('tr').pending} AS pending_cents,
              tr.cancelled_by, tr.street_hail, split_part(btrim(cu.full_name), ' ', 1) AS rider_first_name,
              CASE WHEN tr.status = 'completed' THEN COALESCE(tr.charged_cents, tr.cash_collected_cents, tr.total_cents) ELSE tr.charged_cents END AS fare_cents,
              CASE WHEN tr.status = 'cancelled' THEN (SELECT c.reason FROM trip_cancellations c WHERE c.trip_id = tr.id ORDER BY c.created_at DESC LIMIT 1) END AS cancel_reason,
              (SELECT jsonb_build_object('category', r.category, 'status', r.status, 'created_at', r.created_at) FROM trip_reports r
                WHERE r.trip_id = tr.id AND r.reported_by = 'driver' ORDER BY r.created_at DESC LIMIT 1) AS report,
              CASE WHEN tr.payment_method = 'cash' THEN COALESCE(tr.cash_collected_cents, 0) ELSE 0 END::int AS cash_cents,
              (SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x
                WHERE x.trip_id = tr.id AND x.driver_id = $1 AND x.status <> 'failed')::int AS card_cents
         FROM trips tr LEFT JOIN users cu ON cu.id = tr.customer_id
        WHERE tr.driver_id = $1 AND tr.status IN ('completed', 'cancelled')
          AND ($3::timestamptz IS NULL OR COALESCE(tr.completed_at, tr.cancelled_at, tr.requested_at) < $3)
        ORDER BY COALESCE(tr.completed_at, tr.cancelled_at, tr.requested_at) DESC
        LIMIT $2`, [me.driverId, limit, before ?? null])).rows;
    const days = (await db.query(
      `WITH d AS (SELECT generate_series(date_trunc('day', now() AT TIME ZONE 'America/Toronto') - interval '6 days',
                                         date_trunc('day', now() AT TIME ZONE 'America/Toronto'), interval '1 day') AS local_day)
       SELECT to_char(d.local_day, 'YYYY-MM-DD') AS day,
              count(tr.id)::int AS trips,
              COALESCE(sum(CASE WHEN tr.payment_method = 'cash' THEN COALESCE(tr.cash_collected_cents, 0) ELSE 0 END), 0)::int AS cash_cents,
              COALESCE(sum((SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x
                             WHERE x.trip_id = tr.id AND x.driver_id = $1 AND x.status <> 'failed')), 0)::int AS card_cents
         FROM d LEFT JOIN trips tr ON tr.driver_id = $1 AND tr.status = 'completed'
          AND (tr.completed_at AT TIME ZONE 'America/Toronto') >= d.local_day
          AND (tr.completed_at AT TIME ZONE 'America/Toronto') < d.local_day + interval '1 day'
        GROUP BY d.local_day ORDER BY d.local_day`, [me.driverId])).rows;
    return { days, trips: trips.map((t) => ({ ...t, ended_at: new Date(t.ended_at).toISOString() })) };
  });

  // Everything below needs payments switched on.
  app.addHook('preHandler', async (req, reply) => {
    const path = req.url.split('?')[0]!;
    const ours = path.startsWith('/v1/payments/') && path !== '/v1/payments/config'
      || /^\/v1\/trips\/[^/]+\/(payment|payment\/confirm|tip|receipt)$/.test(path)
      || path.startsWith('/v1/drivers/me/payouts') || /^\/v1\/admin\/(trips\/[^/]+\/(payments|refunds)|payouts\/)/.test(path);
    if (ours && !deps.payments) return reply.status(503).send({ error: 'payments_disabled' });
  });
  const svc = () => deps.payments!;

  // ------------------------------------------------------------------ rider cards
  app.post('/v1/payments/setup', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    return svc().startCardSetup(me.userId, accountOf(req));
  });

  app.get('/v1/payments/methods', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    return svc().listCards(me.userId, accountOf(req));
  });

  app.post('/v1/payments/methods/:id/default', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().min(3).max(100) }).parse(req.params);
    const account = accountOf(req);
    await svc().setDefaultCard(me.userId, id, account);
    return svc().listCards(me.userId, account);
  });

  app.delete('/v1/payments/methods/:id', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: z.string().min(3).max(100) }).parse(req.params);
    const account = accountOf(req);
    await svc().removeCard(me.userId, id, account);
    return svc().listCards(me.userId, account);
  });

  /** Development only (PAYMENTS_PROVIDER=fake): adds a test card without the native card form. */
  app.post('/v1/payments/methods/test-card', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { payment_method, account: asked } = z.object({
      payment_method: z.enum(['pm_card_visa', 'pm_card_mastercard', 'pm_card_chargeDeclined', 'pm_card_threeDSecure2Required']).default('pm_card_visa'),
      account: z.enum(['taxi', 'parcel']).optional(),
    }).parse(req.body ?? {});
    const account = svc().account(asked ?? accountOf(req));
    const g = svc().gatewayFor(account);
    if (!(g instanceof FakeGateway)) return reply.status(404).send({ error: 'not_found' });
    const c = await svc().customerFor(me.userId, account);
    g.addCard(c.customer_id, payment_method);
    return reply.status(201).send(await svc().listCards(me.userId, account));
  });

  // ------------------------------------------------------------------ trip payment
  async function ownTrip(tripId: string, userId: string) {
    return (await db.query(`SELECT id, status, driver_id FROM trips WHERE id = $1 AND customer_id = $2`, [tripId, userId])).rows[0] ?? null;
  }

  app.get('/v1/trips/:id/payment', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    if (!(await ownTrip(id, me.userId))) return reply.status(404).send({ error: 'trip_not_found' });
    const s = await svc().paymentSummary(id);
    return { payments: s.payments, refunds: s.refunds.map(({ amount_cents, reason, status, created_at }) => ({ amount_cents, reason, status, created_at })) };
  });

  /** The app finished 3-D Secure: check the hold and start looking for a driver. */
  app.post('/v1/trips/:id/payment/confirm', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const trip = await ownTrip(id, me.userId);
    if (!trip) return reply.status(404).send({ error: 'trip_not_found' });
    const before = await svc().payment(id, 'fare');
    const p = await svc().confirmTrip(id);
    if (p.status === 'authorized' && before?.status === 'requires_action' && trip.status === 'requested') deps.onAuthorized(id);
    if (p.status === 'failed') {
      await db.query(`UPDATE trips SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'system' WHERE id = $1 AND status = 'requested'`, [id]);
      return reply.status(402).send({ error: 'payment_declined', ...p });
    }
    return p;
  });

  app.post('/v1/trips/:id/tip', async (req, reply) => {
    const me = requireRole(req, reply, 'rider');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { amount_cents } = z.object({ amount_cents: z.number().int().min(100).max(20_000) }).parse(req.body);
    const p = await svc().tip(id, me.userId, amount_cents);
    if (p.status === 'failed') return reply.status(402).send({ error: 'payment_declined', ...p });
    return reply.status(201).send(p);
  });

  /** The rider, the trip's driver, or staff. */
  app.get('/v1/trips/:id/receipt', async (req, reply) => {
    const a = requireAuth(req, reply);
    if (!a) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = (await db.query(
      `SELECT t.customer_id, d.user_id AS driver_user_id FROM trips t LEFT JOIN drivers d ON d.id = t.driver_id WHERE t.id = $1`, [id])).rows[0];
    const allowed = t && ((a.role === 'rider' && t.customer_id === a.userId) || (a.role === 'driver' && t.driver_user_id === a.userId) || a.role === 'admin');
    if (!allowed) return reply.status(404).send({ error: 'trip_not_found' });
    const r = await svc().receipt(id);
    return r ?? reply.status(404).send({ error: 'receipt_not_ready' });
  });

  // ------------------------------------------------------------------ driver payouts
  app.get('/v1/drivers/me/payouts', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return svc().payoutStatus(me.driverId, accountOf(req));
  });

  /** Returns a one-time Stripe link where the driver adds their bank account and identity. */
  app.post('/v1/drivers/me/payouts/onboarding', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return svc().startOnboarding(me.driverId, accountOf(req));
  });

  app.post('/v1/drivers/me/payouts/refresh', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return svc().refreshPayoutAccount(me.driverId, accountOf(req));
  });

  app.post('/v1/drivers/me/payouts/dashboard', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return svc().dashboardLink(me.driverId, accountOf(req));
  });

  /** GST/HST and QST numbers printed on the driver's receipts. Not behind the payments switch. */
  app.put('/v1/drivers/me/tax-numbers', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const body = TaxNumbers.parse(req.body);
    const norm = (v: string | null | undefined) => (v == null ? v : v.replace(/\s+/g, '').toUpperCase());
    const { rows } = await db.query(
      `UPDATE drivers SET gst_hst_number = CASE WHEN $2::boolean THEN $3 ELSE gst_hst_number END,
                          qst_number = CASE WHEN $4::boolean THEN $5 ELSE qst_number END
        WHERE id = $1 RETURNING gst_hst_number, qst_number`,
      [me.driverId, body.gst_hst_number !== undefined, norm(body.gst_hst_number), body.qst_number !== undefined, norm(body.qst_number)]);
    return rows[0];
  });

  // ------------------------------------------------------------------ staff
  app.get('/v1/admin/trips/:id/payments', async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return svc().paymentSummary(id);
  });

  app.post('/v1/admin/trips/:id/refunds', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({
      kind: z.enum(['fare', 'fare_extra', 'tip']).default('fare'),
      /** Omit for a full refund of what is left. */
      amount_cents: z.number().int().positive().optional(),
      reason: z.string().min(3).max(500),
      /** Take the same share back from the driver. False = the platform absorbs the refund. */
      reverse_driver: z.boolean().default(true),
    }).parse(req.body);
    const r = await svc().refund({ trip_id: id, ...body, staff_user_id: me.userId });
    return reply.status(201).send(r);
  });

  app.post('/v1/admin/payouts/retry', async () => ({ retried: await svc().retryFailedTransfers() }));

  // ------------------------------------------------------------------ webhook
  // Stripe signs the raw bytes, so this route keeps the body unparsed.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/v1/payments/webhook', async (req, reply) => {
      if (!deps.payments) return reply.status(503).send({ error: 'payments_disabled' });
      const sig = req.headers['stripe-signature'];
      // Both Stripe accounts (taxi, parcel) may send here: the signing secret that verifies tells which.
      const { event: ev } = deps.payments.parseWebhook(req.body as Buffer, typeof sig === 'string' ? sig : undefined);
      const r = await deps.payments.handleEvent(ev);
      if (r.start_dispatch) {
        const t = (await db.query(`SELECT status FROM trips WHERE id = $1`, [r.start_dispatch])).rows[0];
        if (t?.status === 'requested') deps.onAuthorized(r.start_dispatch);
      }
      return { received: true, duplicate: r.duplicate };
    });
  });
}

/** Maps payment errors to HTTP responses. Returns null for other errors. */
export function paymentErrorResponse(err: unknown): { status: number; body: Record<string, unknown> } | null {
  if (err instanceof PaymentError) return { status: err.status, body: { error: err.code, ...err.extra } };
  if (err instanceof GatewayError) return { status: err.status, body: { error: err.code, detail: err.message } };
  return null;
}
