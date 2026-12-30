import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireDriver } from './auth';
import { publicRating, RATING_DAYS, riderRatingSql } from './ratings';
import { lastReportSql, shortNameSql } from './ride-records';

/**
 * Driver app, Earnings and account:
 *   GET /v1/drivers/me/earnings/period?period=day|week|month|year&date=YYYY-MM-DD   one period: total, bars, stats, trips
 *   GET /v1/drivers/me/trips/:id        one past ride: customer, times, route, how the pay was worked out
 *   GET /v1/drivers/me/address          the driver's home address
 *   PUT /v1/drivers/me/address
 * Dates are local (Ottawa/Gatineau). Everything works with payments off too (cash only).
 */
const TZ = 'America/Toronto';
const MAX_TRIPS = 100;
const MAX_PATH = 200;

/**
 * SQL: what trip `alias` earned driver $1: card transfers (tips included), their share of a cash ride,
 * company-account share. A cash ride counts what the driver keeps: the cash taken less TransPo's part
 * (cash_due_cents; unknown on older rides, which count in full).
 */
export const paidSql = (alias: string) => ({
  card: `(SELECT COALESCE(sum(x.amount_cents - x.reversed_cents), 0) FROM driver_transfers x
           WHERE x.trip_id = ${alias}.id AND x.driver_id = $1 AND x.status <> 'failed')::int`,
  cash: `(CASE WHEN ${alias}.payment_method = 'cash' THEN COALESCE(${alias}.cash_collected_cents, 0) - COALESCE(${alias}.cash_due_cents, 0) ELSE 0 END)::int`,
  /** TransPo's part of the cash taken, which comes off the next card payouts. */
  cashDue: `(CASE WHEN ${alias}.payment_method = 'cash' THEN COALESCE(${alias}.cash_due_cents, 0) ELSE 0 END)::int`,
  invoice: `(CASE WHEN ${alias}.payment_method = 'invoice' THEN COALESCE(${alias}.invoice_driver_cents, 0) ELSE 0 END)::int`,
  /**
   * Finished trip with no transfer to the driver yet: payments are off, or the customer's card payment
   * didn't go through. The driver's share by the price agreed. A street hail counts once it is paid.
   */
  pending: `(CASE WHEN ${alias}.status = 'completed' AND NOT ${alias}.street_hail AND COALESCE(${alias}.payment_method, 'card') = 'card'
              AND NOT EXISTS (SELECT 1 FROM driver_transfers x WHERE x.trip_id = ${alias}.id AND x.driver_id = $1)
             THEN COALESCE((COALESCE(${alias}.final_quote, ${alias}.quote)->'driver_payout'->>'net_to_driver_cents')::int, 0) ELSE 0 END)::int`,
  /** Tip given in the app after the ride (a separate payment, not in the trip's price). */
  lateTip: `(SELECT COALESCE(sum(p.captured_cents), 0) FROM payments p
              WHERE p.trip_id = ${alias}.id AND p.kind = 'tip' AND p.status = 'captured')::int`,
});

/**
 * SQL columns: how the money a customer paid for trip `alias` was split. The four parts add up to
 * customer_cents. Tips given after the ride go to the driver; the GST/QST TransPo charges on its fee is
 * taken from the driver's part and goes to taxes; a promo discount is paid by TransPo out of its fee.
 */
export function splitSql(alias: string): string {
  const q = `COALESCE(${alias}.final_quote, ${alias}.quote)`;
  const n = (path: string) => `COALESCE((${q}${path})::int, 0)`;
  const feeTax = `(CASE WHEN ${alias}.payment_method = 'cash' THEN COALESCE((${alias}.cash_breakdown->>'platform_fee_tax_cents')::int, 0)
                  ELSE (SELECT COALESCE(sum((x.breakdown->>'platform_fee_tax_cents')::int), 0) FROM driver_transfers x WHERE x.trip_id = ${alias}.id) END)::int`;
  const promo = `COALESCE(${alias}.promo_discount_cents, 0)`;
  const total = n(`->>'total_cents'`), net = n(`->'driver_payout'->>'net_to_driver_cents'`), tax = n(`->>'tax_total_cents'`);
  return `(${total} - ${promo} + ${paidSql(alias).lateTip}) AS customer_cents,
          (${net} + ${paidSql(alias).lateTip} - ${feeTax}) AS driver_cents,
          (${alias}.platform_fee_cents - ${promo}) AS fee_cents,
          (${tax} + ${feeTax}) AS tax_cents,
          GREATEST(0, ${total} - ${net} - ${alias}.platform_fee_cents - ${tax}) AS other_cents`;
}

export interface EarningLine { code: 'fare' | 'tip' | 'gst' | 'qst' | 'fare_tax' | 'platform_fee' | 'fee_gst' | 'fee_qst' | 'fee_hst' | 'refund' | 'taxes_net' | 'unpaid' | 'cash' | 'cash_less'; amount_cents: number }
interface TransferRow { kind: 'fare' | 'fare_extra' | 'tip'; status: 'held' | 'sent' | 'failed'; amount_cents: number; reversed_cents: number; breakdown: Record<string, unknown> }

/**
 * How a ride's pay was worked out, as lines that add up to the total: fare + tip + the GST/QST passed on
 * to the driver - TransPo's fee - the GST/QST on that fee - refunds taken back. Money still on its way
 * (a declined extra charge, a failed transfer) shows as 'unpaid', so the sum always matches what was paid.
 */
export function earningLines(t: {
  payment_method: string | null; cash_cents: number; invoice_cents: number;
  /** Cash ride: how the driver's share was worked out (null on older rides). */
  cash_breakdown?: Record<string, unknown> | null;
  /** The driver's share when no transfer exists yet (paidSql.pending). */
  pending_cents?: number;
  quote: { fare_cents?: number; surcharges?: { amount_cents: number }[]; tip_cents?: number } | null; platform_fee_cents: number; transfers: TransferRow[];
}): { total_cents: number; lines: EarningLine[] } {
  const sum = (l: EarningLine[]) => l.reduce((n, x) => n + x.amount_cents, 0);
  const keep = (l: EarningLine[]) => l.filter((x) => x.amount_cents !== 0);
  if (t.payment_method === 'cash' && t.cash_breakdown) {
    const lines = shareLines(t.cash_breakdown);
    // Cash above the fare is a tip the driver keeps; less than the fare is their loss.
    const over = t.cash_cents - sum(lines);
    const tip = lines.find((x) => x.code === 'tip')!;
    if (over > 0) tip.amount_cents += over;
    return { total_cents: t.cash_cents, lines: keep(over < 0 ? [...lines, { code: 'cash_less', amount_cents: over }] : lines) };
  }
  if (t.payment_method === 'cash') return { total_cents: t.cash_cents, lines: keep([{ code: 'cash', amount_cents: t.cash_cents }]) };
  const fare = (t.quote?.fare_cents ?? 0) + (t.quote?.surcharges ?? []).reduce((n, x) => n + x.amount_cents, 0);
  if (t.payment_method === 'invoice') {
    const lines: EarningLine[] = [{ code: 'fare', amount_cents: fare }, { code: 'tip', amount_cents: t.quote?.tip_cents ?? 0 }, { code: 'platform_fee', amount_cents: -t.platform_fee_cents }];
    // Company accounts keep only the driver's share: the taxes in it, both ways, are the difference.
    return { total_cents: t.invoice_cents, lines: keep([...lines, { code: 'taxes_net', amount_cents: t.invoice_cents - sum(lines) }]) };
  }
  const total = t.transfers.filter((x) => x.status !== 'failed').reduce((n, x) => n + x.amount_cents - x.reversed_cents, 0);
  if (!t.transfers.length) {
    if (!t.pending_cents) return { total_cents: 0, lines: [] };
    return { total_cents: t.pending_cents, lines: keep([{ code: 'fare', amount_cents: fare }, { code: 'tip', amount_cents: t.quote?.tip_cents ?? 0 }, { code: 'platform_fee', amount_cents: -t.platform_fee_cents }]) };
  }
  const lines: EarningLine[] = [];
  const main = t.transfers.find((x) => x.kind === 'fare');
  if (main) lines.push(...shareLines(main.breakdown));
  const late = t.transfers.filter((x) => x.kind === 'tip').reduce((n, x) => n + x.amount_cents, 0);
  const tip = lines.find((x) => x.code === 'tip');
  if (tip) tip.amount_cents += late; else lines.push({ code: 'tip', amount_cents: late });
  lines.push({ code: 'refund', amount_cents: -t.transfers.filter((x) => x.status !== 'failed').reduce((n, x) => n + x.reversed_cents, 0) });
  return { total_cents: total, lines: keep([...lines, { code: 'unpaid', amount_cents: total - sum(lines) }]) };
}

/** The driver's share of the price, from the breakdown kept when the ride was settled. */
function shareLines(b: Record<string, unknown>): EarningLine[] {
  const n = (k: string) => (typeof b[k] === 'number' ? (b[k] as number) : 0);
  const lines: EarningLine[] = [{ code: 'fare', amount_cents: n('net_cents') + n('platform_fee_cents') }, { code: 'tip', amount_cents: n('tip_cents') }];
  // Passed on to the driver only when the driver files the tax (0 otherwise).
  const tax = n('tax_cents'), gst = n('fare_gst_cents'), qst = n('fare_qst_cents');
  if (tax && gst + qst === tax) lines.push({ code: 'gst', amount_cents: gst }, { code: 'qst', amount_cents: qst });
  else lines.push({ code: 'fare_tax', amount_cents: tax });
  const ft = (b.platform_fee_taxes ?? {}) as Record<string, number>;
  return [...lines, { code: 'platform_fee', amount_cents: -n('platform_fee_cents') },
    { code: 'fee_gst', amount_cents: -(ft.GST ?? 0) }, { code: 'fee_qst', amount_cents: -(ft.QST ?? 0) }, { code: 'fee_hst', amount_cents: -(ft.HST ?? 0) }];
}

/** Real calendar days only ("2026-02-31" would be an error in SQL). */
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; });
const PeriodQ = z.object({ period: z.enum(['day', 'week', 'month', 'year']).default('day'), date: Day.optional() });
const line = (max: number) => z.string().trim().min(1).max(max);
const Address = z.object({
  line: line(120), unit: z.string().trim().max(20).nullable().optional(), city: line(80),
  province: z.enum(['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT']),
  postal_code: z.string().transform((v) => v.replace(/\s+/g, '').toUpperCase()).pipe(z.string().regex(/^[A-Z]\d[A-Z]\d[A-Z]\d$/)).transform((v) => `${v.slice(0, 3)} ${v.slice(3)}`),
});

export function registerDriverEarnings(app: FastifyInstance, deps: { db: pg.Pool }) {
  const { db } = deps;
  const paid = paidSql('tr');

  app.get('/v1/drivers/me/earnings/period', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const parsed = PeriodQ.safeParse(req.query);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_request' });
    const { period, date } = parsed.data;
    const b = (await db.query(
      `WITH x AS (SELECT date_trunc($1, LEAST(COALESCE($2::date::timestamp, now() AT TIME ZONE '${TZ}'), now() AT TIME ZONE '${TZ}')) AS d)
       SELECT to_char(d, 'YYYY-MM-DD') AS "from", to_char(d + ('1 ' || $1)::interval, 'YYYY-MM-DD') AS "to",
              d + ('1 ' || $1)::interval > (now() AT TIME ZONE '${TZ}') AS current FROM x`, [period, date ?? null])).rows[0] as { from: string; to: string; current: boolean };
    const args = [me.driverId, b.from, b.to];
    const at = (n: number) => `($${n}::date::timestamp AT TIME ZONE '${TZ}')`;
    const done = `tr.driver_id = $1 AND tr.status = 'completed' AND tr.completed_at >= ${at(2)} AND tr.completed_at < ${at(3)}`;
    const ended = 'COALESCE(tr.completed_at, tr.cancelled_at, tr.requested_at)';

    const [services, split, stats, bars, trips] = await Promise.all([
      db.query(
        `SELECT service_type AS service, count(*)::int AS trips, sum(card)::int AS card_cents, sum(cash)::int AS cash_cents, sum(cash_due)::int AS cash_due_cents, sum(invoice)::int AS invoice_cents, sum(pending)::int AS pending_cents,
                sum(tips)::int AS tips_cents, sum(distance_m)::int AS distance_m
           FROM (SELECT tr.service_type, tr.distance_m, ${paid.card} AS card, ${paid.cash} AS cash, ${paid.cashDue} AS cash_due, ${paid.invoice} AS invoice, ${paid.pending} AS pending,
                        COALESCE((COALESCE(tr.final_quote, tr.quote)->>'tip_cents')::int, 0) + ${paid.lateTip} AS tips
                   FROM trips tr WHERE ${done}) t GROUP BY 1 ORDER BY 1 DESC`, args),
      db.query(
        `SELECT COALESCE(sum(customer_cents), 0)::int AS customer_cents, COALESCE(sum(driver_cents), 0)::int AS driver_cents, COALESCE(sum(fee_cents), 0)::int AS fee_cents,
                COALESCE(sum(tax_cents), 0)::int AS tax_cents, COALESCE(sum(other_cents), 0)::int AS other_cents
           FROM (SELECT ${splitSql('tr')} FROM trips tr WHERE ${done} AND COALESCE(tr.final_quote, tr.quote) IS NOT NULL) t`, args),
      db.query(
        `SELECT (SELECT COALESCE(sum(EXTRACT(EPOCH FROM (LEAST(COALESCE(s.ended_at, now()), ${at(3)}) - GREATEST(s.started_at, ${at(2)})))), 0)::int
                   FROM driver_online_sessions s WHERE s.driver_id = $1 AND s.started_at < ${at(3)} AND COALESCE(s.ended_at, now()) > ${at(2)}) AS online_seconds,
                (SELECT count(*)::int FROM trips tr WHERE tr.driver_id = $1 AND tr.status = 'cancelled' AND tr.cancelled_at >= ${at(2)} AND tr.cancelled_at < ${at(3)}) AS cancelled,
                (SELECT count(DISTINCT o.trip_id)::int FROM driver_offers o JOIN trips t ON t.id = o.trip_id
                  WHERE o.driver_id = $1 AND o.result IN ('timeout', 'declined') AND t.driver_id IS DISTINCT FROM $1
                    AND o.offered_at >= ${at(2)} AND o.offered_at < ${at(3)}) AS not_taken`, args),
      period === 'day' ? { rows: [] } : db.query(
        `SELECT to_char(g.d, 'YYYY-MM-DD') AS "from", COALESCE(sum(t.amount), 0)::int AS total_cents, count(t.amount)::int AS trips
           FROM generate_series($2::date::timestamp, $3::date::timestamp - interval '1 day', '1 ${period === 'year' ? 'month' : 'day'}'::interval) g(d)
           LEFT JOIN (SELECT date_trunc('${period === 'year' ? 'month' : 'day'}', tr.completed_at AT TIME ZONE '${TZ}') AS d, ${paid.card} + ${paid.cash} + ${paid.invoice} + ${paid.pending} AS amount
                        FROM trips tr WHERE ${done}) t ON t.d = g.d
          GROUP BY g.d ORDER BY g.d`, args),
      db.query(
        `SELECT tr.id, tr.service_type, tr.status, ${ended} AS ended_at, tr.pickup_address, tr.dropoff_address, tr.distance_m, tr.payment_method, tr.cancelled_by, tr.street_hail,
                COALESCE((COALESCE(tr.final_quote, tr.quote)->>'tip_cents')::int, 0) + ${paid.lateTip} AS tip_cents,
                ${paid.card} AS card_cents, ${paid.cash} AS cash_cents, ${paid.cashDue} AS cash_due_cents, ${paid.invoice} AS invoice_cents, ${paid.pending} AS pending_cents
           FROM trips tr WHERE tr.driver_id = $1 AND tr.status IN ('completed', 'cancelled') AND ${ended} >= ${at(2)} AND ${ended} < ${at(3)}
          ORDER BY ${ended} DESC LIMIT ${MAX_TRIPS}`, args),
    ]);
    const add = (k: 'trips' | 'card_cents' | 'cash_cents' | 'cash_due_cents' | 'invoice_cents' | 'pending_cents' | 'tips_cents' | 'distance_m') => services.rows.reduce((n, r) => n + r[k], 0) as number;
    const total = add('card_cents') + add('cash_cents') + add('invoice_cents') + add('pending_cents');
    const online = stats.rows[0].online_seconds as number;
    return {
      period, from: b.from, to: b.to, current: b.current,
      total_cents: total, card_cents: add('card_cents'), cash_cents: add('cash_cents'), invoice_cents: add('invoice_cents'), pending_cents: add('pending_cents'), tips_cents: add('tips_cents'),
      /**
       * The driver already holds collected_cents in cash (their share + TransPo's part, due_cents), so for this
       * period TransPo pays them total - collected; below zero, it comes off their next card payouts.
       */
      cash: { collected_cents: add('cash_cents') + add('cash_due_cents'), due_cents: add('cash_due_cents'), to_pay_cents: total - add('cash_cents') - add('cash_due_cents') },
      services: services.rows, bars: bars.rows, fare_breakdown: split.rows[0],
      stats: {
        completed: add('trips'), cancelled: stats.rows[0].cancelled, not_taken: stats.rows[0].not_taken, online_seconds: online, distance_m: add('distance_m'),
        /** Under 10 minutes online, an hourly figure means nothing. */
        per_hour_cents: online >= 600 ? Math.round((total - add('tips_cents')) / (online / 3600)) : null,
      },
      trips: trips.rows.map((t) => ({ ...t, ended_at: new Date(t.ended_at).toISOString() })),
      /** The list stops at 100 trips (older ones are in My rides). */
      trips_cut: trips.rows.length >= MAX_TRIPS,
    };
  });

  app.get('/v1/drivers/me/trips/:id', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.status(404).send({ error: 'trip_not_found' });
    const t = (await db.query(
      `SELECT t.id, t.service_type, t.status, t.cancelled_by, t.street_hail, t.payment_method, t.pickup_address, t.dropoff_address, t.stops, t.distance_m, t.wait_seconds,
              ST_Y(t.pickup_point::geometry) AS plat, ST_X(t.pickup_point::geometry) AS plng, ST_Y(t.dropoff_point::geometry) AS dlat, ST_X(t.dropoff_point::geometry) AS dlng,
              t.requested_at, t.matched_at, t.arrived_at, COALESCE(t.started_at, p.picked_up_at) AS started_at, t.completed_at, t.cancelled_at,
              CASE WHEN t.street_hail THEN NULL ELSE ${shortNameSql('COALESCE(t.passenger_name, cu.full_name)')} END AS customer_name,
              CASE WHEN t.street_hail THEN NULL ELSE ${riderRatingSql('t.customer_id')} END AS customer_rating,
              (t.quote->>'total_cents')::int AS estimate_cents, COALESCE(t.final_quote, t.quote) AS q, t.platform_fee_cents, t.charged_cents,
              ${paidSql('t').cash} AS cash_cents, ${paidSql('t').cashDue} AS cash_due_cents, t.cash_breakdown, ${paidSql('t').invoice} AS invoice_cents, ${paidSql('t').pending} AS pending_cents, ${splitSql('t')},
              (SELECT stars FROM rider_ratings r WHERE r.trip_id = t.id) AS my_stars, ${lastReportSql('driver')} AS report
         FROM trips t JOIN users cu ON cu.id = t.customer_id LEFT JOIN parcels p ON p.trip_id = t.id
        WHERE t.id = $2 AND t.driver_id = $1 AND t.status IN ('completed', 'cancelled')`, [me.driverId, id.data])).rows[0];
    if (!t) return reply.status(404).send({ error: 'trip_not_found' });
    const [transfers, path] = await Promise.all([
      db.query(
        `SELECT p.kind, x.status, x.amount_cents, x.reversed_cents, x.breakdown FROM driver_transfers x JOIN payments p ON p.id = x.payment_id
          WHERE x.trip_id = $2 AND x.driver_id = $1 ORDER BY x.created_at`, [me.driverId, id.data]),
      // The way driven with the customer, thinned (GPS trails are erased after a while: then no line).
      db.query(
        `SELECT lat, lng FROM (SELECT ST_Y(point::geometry) AS lat, ST_X(point::geometry) AS lng, recorded_at,
                  row_number() OVER (ORDER BY recorded_at) AS n, count(*) OVER () AS total
             FROM trip_locations WHERE trip_id = $1 AND driver_id = $2 AND recorded_at >= $3 AND recorded_at <= $4) x
          WHERE n = 1 OR n = total OR n % GREATEST(1, ceil(total / ${MAX_PATH}.0)::int) = 0 ORDER BY recorded_at`,
        [id.data, me.driverId, t.started_at ?? t.requested_at, t.completed_at ?? t.cancelled_at ?? new Date()]),
    ]);
    const done = t.status === 'completed';
    const secs = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, Math.round((b.getTime() - a.getTime()) / 1000)) : null);
    const pay = earningLines({ payment_method: t.payment_method, cash_cents: t.cash_cents, cash_breakdown: t.cash_breakdown, invoice_cents: t.invoice_cents, pending_cents: t.pending_cents, quote: t.q, platform_fee_cents: t.platform_fee_cents, transfers: transfers.rows });
    return {
      id: t.id, service_type: t.service_type, status: t.status, cancelled_by: t.cancelled_by, street_hail: t.street_hail, payment_method: t.payment_method,
      customer: t.street_hail ? null : { name: t.customer_name, rating: publicRating(t.customer_rating) },
      pickup: { lat: t.plat, lng: t.plng, address: t.pickup_address }, dropoff: { lat: t.dlat, lng: t.dlng, address: t.dropoff_address }, stops: t.stops ?? [],
      path: path.rows,
      times: { requested_at: t.requested_at, accepted_at: t.matched_at, arrived_at: t.arrived_at, started_at: t.started_at, completed_at: t.completed_at, cancelled_at: t.cancelled_at },
      distance_m: t.distance_m, wait_seconds: t.wait_seconds,
      to_pickup_seconds: secs(t.matched_at, t.arrived_at ?? t.started_at), ride_seconds: done ? secs(t.started_at, t.completed_at) : null,
      /** Shown to the customer when booking (null for street hails); fare = what was charged, later tip excluded. */
      estimate_cents: t.street_hail ? null : t.estimate_cents, fare_cents: done ? t.charged_cents ?? t.q?.total_cents ?? null : t.charged_cents,
      earnings: t.pending_cents > 0 ? { ...pay, pending: true } : pay,
      /** Cash ride: what the driver took, and TransPo's part of it (off their next card payouts). */
      cash: done && t.payment_method === 'cash' ? { collected_cents: t.cash_cents + t.cash_due_cents, due_cents: t.cash_due_cents } : null,
      fare_breakdown: done && t.q ? { customer_cents: t.customer_cents, driver_cents: t.driver_cents, fee_cents: t.fee_cents, tax_cents: t.tax_cents, other_cents: t.other_cents } : null,
      my_stars: t.my_stars ?? null,
      can_rate: done && !t.street_hail && t.my_stars == null && Date.now() - t.completed_at.getTime() < RATING_DAYS * 86_400_000,
      report: t.report,
    };
  });

  app.get('/v1/drivers/me/address', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    return { address: (await db.query(`SELECT home_address FROM drivers WHERE id = $1`, [me.driverId])).rows[0]?.home_address ?? null };
  });

  app.put('/v1/drivers/me/address', async (req, reply) => {
    const me = await requireDriver(req, reply, db);
    if (!me) return reply;
    const b = Address.safeParse(req.body ?? {});
    if (!b.success) return reply.status(400).send({ error: 'invalid_address' });
    const address = { ...b.data, unit: b.data.unit || null };
    await db.query(`UPDATE drivers SET home_address = $2 WHERE id = $1`, [me.driverId, address]);
    return { address };
  });
}
