import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { requireRole } from './auth';
import { parsePeriod, toCsv, type Report } from './quebec/reports';

const TZ = 'America/Toronto';
const money = (c: number) => (c / 100).toFixed(2);

const FeeRuleBody = z.object({
  rate: z.number().min(0).max(0.5),
  flat_cents: z.number().int().min(0).max(10_000),
});
const FeesBody = z.object({ taxi: FeeRuleBody, parcel: FeeRuleBody });

/**
 * Staff: markets (brand, operator, TransPo's fee) and the platform fee report.
 *  GET  /v1/admin/markets                       every market's settings in force
 *  PUT  /v1/admin/markets/:code/fees            new fee amounts for a market (a new version; old trips keep theirs)
 *  GET  /v1/admin/reports/platform-fees?period=2026-12[&format=csv]
 */
export function registerMarkets(app: FastifyInstance, deps: { db: pg.Pool; defaultFeeRate: number }) {
  const { db } = deps;
  // Placeholder fees (seeded, never agreed) are fine for tests and a closed pilot, not for real money.
  if (process.env.NODE_ENV === 'production') {
    db.query(`SELECT DISTINCT ON (m.jurisdiction_id) j.code, (m.platform_fee->>'placeholder')::boolean AS placeholder
                FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id ORDER BY m.jurisdiction_id, m.version DESC`)
      .then(({ rows }) => {
        const codes = rows.filter((r) => r.placeholder).map((r) => r.code);
        if (codes.length) app.log.warn({ markets: codes }, 'platform fees are still placeholders: set them in the portal (Frais plateforme)');
      })
      .catch(() => undefined);
  }

  app.get('/v1/admin/markets', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const { rows } = await db.query(
      `SELECT DISTINCT ON (m.jurisdiction_id) m.id, j.code AS market, j.name AS jurisdiction_name, m.version, m.effective_from,
              m.brand, m.platform_fee, m.receipt, row_to_json(o) AS operator
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
         LEFT JOIN operators o ON o.code = m.operator_code
        WHERE m.effective_from <= now()
        ORDER BY m.jurisdiction_id, m.version DESC`);
    return {
      markets: rows.sort((a, b) => a.market.localeCompare(b.market)),
      /** Everywhere else: TransPo, PLATFORM_FEE_RATE on the pre-tax fare. */
      default_fee_rate: deps.defaultFeeRate,
    };
  });

  app.put('/v1/admin/markets/:code/fees', async (req, reply) => {
    const me = requireRole(req, reply, 'admin');
    if (!me) return reply;
    const { code } = z.object({ code: z.string().max(40) }).parse(req.params);
    const body = FeesBody.parse(req.body);
    // A new version: trips already booked keep the rule they were priced with.
    const { rows } = await db.query(
      `INSERT INTO market_settings (jurisdiction_id, version, operator_code, brand, platform_fee, receipt)
       SELECT m.jurisdiction_id, m.version + 1, m.operator_code, m.brand, $2::jsonb, m.receipt
         FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id
        WHERE j.code = $1 ORDER BY m.version DESC LIMIT 1
       RETURNING id, version, platform_fee`,
      [code, { taxi: body.taxi, parcel: body.parcel, placeholder: false }]);
    if (!rows[0]) return reply.status(404).send({ error: 'market_not_found' });
    req.log.info({ market: code, fees: body, by: me.userId }, 'platform fee changed');
    return rows[0];
  });

  app.get('/v1/admin/reports/platform-fees', async (req, reply) => {
    if (!requireRole(req, reply, 'admin')) return reply;
    const q = z.object({ period: z.string(), format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    let p;
    try { p = parsePeriod(q.period); } catch (e) { return reply.status(400).send({ error: 'invalid_period', detail: (e as Error).message }); }
    const r = await platformFeeReport(db, p.from, p.to, p.label);
    if (q.format === 'csv') {
      return reply.header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="platform-fees-${p.label}.csv"`)
        .send(toCsv(r.detail));
    }
    return r;
  });
}

export interface FeeSummaryRow {
  market: string; operator_code: string | null; service_type: 'taxi' | 'parcel';
  trips: number; charged_cents: number; refunded_cents: number; fee_cents: number; fee_net_cents: number; paid_out_cents: number;
}

/**
 * TransPo's fee on paid trips completed in a period (local dates, end exclusive), per market, operator
 * and service. A refund gives back the same share of the fee as of the charge (fee_net_cents), which
 * is what happens to the money when staff take back the driver's share proportionally.
 */
export async function platformFeeReport(db: pg.Pool, from: string, to: string, label: string) {
  const { rows } = await db.query(
    `SELECT t.id, to_char(t.completed_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI') AS completed_at, t.service_type,
            COALESCE(j.code, 'default') AS market, t.operator_code, t.platform_fee_cents AS fee,
            pay.charged, pay.refunded, COALESCE(tr.paid, 0)::int AS paid_out
       FROM trips t
       LEFT JOIN market_settings m ON m.id = t.market_setting_id LEFT JOIN jurisdictions j ON j.id = m.jurisdiction_id
       JOIN LATERAL (SELECT COALESCE(SUM(p.captured_cents), 0)::int AS charged, COALESCE(SUM(p.refunded_cents), 0)::int AS refunded
                       FROM payments p WHERE p.trip_id = t.id AND p.kind IN ('fare', 'fare_extra') AND p.status = 'captured') pay ON pay.charged > 0
       LEFT JOIN LATERAL (SELECT SUM(x.amount_cents - x.reversed_cents) AS paid FROM driver_transfers x JOIN payments p ON p.id = x.payment_id
                           WHERE x.trip_id = t.id AND p.kind IN ('fare', 'fare_extra')) tr ON true
      WHERE t.completed_at >= ($1::timestamp AT TIME ZONE '${TZ}') AND t.completed_at < ($2::timestamp AT TIME ZONE '${TZ}')
      ORDER BY t.completed_at`, [from, to]);
  const netFee = (x: { fee: number; charged: number; refunded: number }) =>
    Math.round(x.fee * (1 - Math.min(x.refunded, x.charged) / x.charged));

  const groups = new Map<string, FeeSummaryRow>();
  for (const x of rows) {
    const key = `${x.market}|${x.operator_code ?? ''}|${x.service_type}`;
    const g = groups.get(key) ?? { market: x.market, operator_code: x.operator_code, service_type: x.service_type, trips: 0, charged_cents: 0, refunded_cents: 0, fee_cents: 0, fee_net_cents: 0, paid_out_cents: 0 };
    g.trips += 1; g.charged_cents += x.charged; g.refunded_cents += x.refunded; g.fee_cents += x.fee; g.fee_net_cents += netFee(x); g.paid_out_cents += x.paid_out;
    groups.set(key, g);
  }
  const summary = [...groups.values()];
  const total = summary.reduce((s, g) => ({ trips: s.trips + g.trips, charged_cents: s.charged_cents + g.charged_cents, fee_cents: s.fee_cents + g.fee_cents, fee_net_cents: s.fee_net_cents + g.fee_net_cents }),
    { trips: 0, charged_cents: 0, fee_cents: 0, fee_net_cents: 0 });
  const detail: Report = {
    title: `Frais de plateforme TransPo / TransPo platform fees ${label}`,
    period: label,
    columns: ['trip_id', 'completed_at', 'market', 'operator', 'service', 'charged', 'refunded', 'platform_fee', 'platform_fee_after_refunds', 'paid_to_driver'],
    rows: rows.map((x) => [x.id, x.completed_at, x.market, x.operator_code ?? '', x.service_type, money(x.charged), money(x.refunded), money(x.fee), money(netFee(x)), money(x.paid_out)]),
    warnings: [],
  };
  return { period: label, summary, total, detail };
}
