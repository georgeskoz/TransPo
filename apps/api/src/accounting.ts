import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  chargeEntry, cashEntry, chargeParts, driverStatement, filterEntries, grossOf, journal, journalCsv, ledgerCsv, payoutEntry, quickMethodAmounts, reconcile,
  refundEntry, reversalEntry, scaleParts, summarize, summaryCsv, taxRemittance, csv, dollars, isTaxRemitter, isQuebec,
  type ChargeParts, type LedgerEntry, type LedgerFilter, type PaymentKind, type TaxRemitter,
} from '@transpo/pricing';
import type { StripeAccountKey } from './payments/gateway';
import type { PaymentsService } from './payments/service';

/**
 * Accounting for the admin portal (page /accounting, Comptabilité). Every money event of a period
 * as ledger entries (charges, refunds, driver payouts and reversals, split into fare, regulatory
 * fees, GST/QST/HST, tips, TransPo's fee and the GST/QST on it), and the reports built from them in
 * @transpo/pricing (accounting.ts):
 *
 *   GET /v1/admin/accounting/summary?from&to&group=day|month   revenue, tax, fees and payouts per day or month
 *   GET /v1/admin/accounting/ledger?from&to                    every entry
 *   GET /v1/admin/accounting/journal?from&to                   double-entry journal (for the accounting software)
 *   GET /v1/admin/accounting/tax?from&to                       GST/QST (HST) to remit, and what drivers remit
 *   GET /v1/admin/accounting/drivers?from&to                   each driver's earnings
 *   GET /v1/admin/accounting/drivers/:id/statement?from&to     one driver's statement
 *   GET /v1/admin/accounting/stripe?from&to                    reconciliation with Stripe's balance
 *
 * Filters on all: market (CA-QC also matches CA-QC-GATINEAU), driver, service; &format=csv.
 * Dates are local (America/Toronto, the same as Quebec), `to` exclusive. Super admins, admins and
 * finance (Comptabilité) only.
 */
const TZ = 'America/Toronto';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;
const localDay = (col: string) => `to_char(${col} AT TIME ZONE '${TZ}', 'YYYY-MM-DD')`;

const Query = z.object({
  from: z.string().regex(DAY), to: z.string().regex(DAY),
  market: z.string().max(40).optional(), driver: z.string().uuid().optional(), service: z.enum(['taxi', 'parcel']).optional(),
  group: z.enum(['day', 'month']).default('day'), format: z.enum(['json', 'csv']).default('json'),
});

interface TripInfo {
  id: string; service_type: 'taxi' | 'parcel'; market: string; operator_code: string | null; operator_name: string | null; driver_id: string | null; driver_name: string | null;
  tax_remitter: TaxRemitter; charged_cents: number | null; parts: ChargeParts | null;
}

/** Builds the ledger entries for [from, to) (local dates); filters are applied by the caller. */
export async function loadLedger(db: pg.Pool, from: string, to: string, defaultRemitter: (market: string) => TaxRemitter): Promise<LedgerEntry[]> {
  const range = [from, to];
  const inRange = (col: string) => `${col} >= ($1::date::timestamp AT TIME ZONE '${TZ}') AND ${col} < ($2::date::timestamp AT TIME ZONE '${TZ}')`;
  const [charges, refunds, transfers, cash] = await Promise.all([
    // A fare is charged at drop-off; a meter top-up and a tip when they are made.
    db.query(
      `SELECT p.id, p.trip_id, p.kind, p.status, p.captured_cents, p.stripe_charge_id, p.stripe_account,
              CASE WHEN p.kind = 'fare' THEN COALESCE(t.completed_at, p.updated_at) ELSE p.created_at END AS at
         FROM payments p JOIN trips t ON t.id = p.trip_id
        WHERE p.status = 'captured' AND p.captured_cents > 0
          AND ${inRange(`CASE WHEN p.kind = 'fare' THEN COALESCE(t.completed_at, p.updated_at) ELSE p.created_at END`)}`, range),
    db.query(
      `SELECT r.id, r.trip_id, r.payment_id, r.amount_cents, r.reversal_cents, r.cash_reopened_cents, r.status, r.stripe_refund_id, r.created_at AS at,
              p.kind, p.captured_cents, p.stripe_account, x.status AS transfer_status, x.sent_at AS transfer_sent_at, x.stripe_transfer_id
         FROM refunds r JOIN payments p ON p.id = r.payment_id LEFT JOIN driver_transfers x ON x.payment_id = p.id
        WHERE r.status <> 'failed' AND ${inRange('r.created_at')}`, range),
    db.query(
      `SELECT x.id, x.trip_id, x.payment_id, x.amount_cents, x.reversed_cents, COALESCE(x.cash_offset_cents, 0) AS cash_offset, x.status, x.stripe_transfer_id, p.kind, p.stripe_account,
              COALESCE(x.sent_at, x.created_at) AS at,
              (SELECT COALESCE(SUM(r.reversal_cents), 0)::int FROM refunds r
                WHERE r.payment_id = x.payment_id AND r.status <> 'failed' AND x.sent_at IS NOT NULL AND r.created_at < x.sent_at) AS reversed_before_send,
              (SELECT COALESCE(SUM(r.cash_reopened_cents), 0)::int FROM refunds r
                WHERE r.payment_id = x.payment_id AND r.status <> 'failed' AND x.sent_at IS NOT NULL AND r.created_at >= x.sent_at) AS reopened_after_send
         FROM driver_transfers x JOIN payments p ON p.id = x.payment_id
        WHERE ${inRange('COALESCE(x.sent_at, x.created_at)')}`, range),
    // Cash rides: TransPo's part of the fare, owed by the driver (older ones without it are left out).
    db.query(`SELECT id AS trip_id, completed_at AS at FROM trips WHERE payment_method = 'cash' AND cash_due_cents IS NOT NULL AND ${inRange('completed_at')}`, range),
  ]);
  const tripIds = [...new Set([...charges.rows, ...refunds.rows, ...transfers.rows, ...cash.rows].map((r) => r.trip_id as string))];
  const trips = await loadTrips(db, tripIds, defaultRemitter);
  const payParts = await paymentParts(db, trips);
  const dayOf = (d: Date) => localDate(d);
  const out: LedgerEntry[] = [];
  const baseOf = (t: TripInfo) => ({ trip_id: t.id, service_type: t.service_type, market: t.market, operator_code: t.operator_code, operator_name: t.operator_name, driver_id: t.driver_id, driver_name: t.driver_name, tax_remitter: t.tax_remitter });

  for (const p of charges.rows) {
    const t = trips.get(p.trip_id); if (!t) continue;
    out.push(chargeEntry({ ...baseOf(t), stripe_account: p.stripe_account }, { id: p.id, at: p.at.toISOString(), day: dayOf(p.at), payment_kind: p.kind as PaymentKind, status: 'captured', stripe_id: p.stripe_charge_id, parts: payParts(t, p.kind, p.captured_cents) }));
  }
  for (const c of cash.rows) {
    const t = trips.get(c.trip_id); if (!t?.parts) continue;
    out.push(cashEntry(baseOf(t), { id: t.id, at: c.at.toISOString(), day: dayOf(c.at), parts: t.parts }));
  }
  for (const r of refunds.rows) {
    const t = trips.get(r.trip_id); if (!t) continue;
    const base = { ...baseOf(t), stripe_account: r.stripe_account };
    out.push(refundEntry(base, { id: r.id, at: r.at.toISOString(), day: dayOf(r.at), payment_kind: r.kind, status: r.status, stripe_id: r.stripe_refund_id, amount_cents: r.amount_cents, reversal_cents: r.reversal_cents, charge: payParts(t, r.kind, r.captured_cents) }));
    // Taken back from a transfer already sent: a reversal on Stripe. (Before sending, the transfer is just smaller.)
    // The part that only undid a cash offset never left Stripe, so it isn't a reversal there.
    if (r.reversal_cents > r.cash_reopened_cents && r.transfer_status === 'sent' && r.transfer_sent_at && r.transfer_sent_at <= r.at) {
      out.push(reversalEntry(base, { id: r.id, at: r.at.toISOString(), day: dayOf(r.at), transfer_stripe_id: r.stripe_transfer_id, amount_cents: r.reversal_cents - r.cash_reopened_cents }));
    }
  }
  for (const x of transfers.rows) {
    const t = trips.get(x.trip_id); if (!t) continue;
    // Less what was kept for cash the driver already collected (as it was when sent).
    const amount = x.status === 'sent' ? x.amount_cents - x.reversed_before_send - x.cash_offset - x.reopened_after_send : x.amount_cents - x.reversed_cents - x.cash_offset;
    if (amount <= 0) continue; // nothing was sent
    out.push(payoutEntry({ ...baseOf(t), stripe_account: x.stripe_account }, { id: x.id, at: x.at.toISOString(), day: dayOf(x.at), status: x.status, stripe_id: x.stripe_transfer_id, amount_cents: amount, payment_kind: x.kind }));
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

async function loadTrips(db: pg.Pool, ids: string[], defaultRemitter: (market: string) => TaxRemitter): Promise<Map<string, TripInfo>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT t.id, t.service_type, COALESCE(mj.code, j.code) AS market, t.operator_code, op.legal_name AS operator_name, t.driver_id, u.full_name AS driver_name,
            t.tax_remitter, t.charged_cents, t.promo_discount_cents, COALESCE(t.final_quote, t.quote) AS q,
            (SELECT x.breakdown FROM driver_transfers x JOIN payments p ON p.id = x.payment_id WHERE p.trip_id = t.id AND p.kind = 'fare' LIMIT 1) AS breakdown, t.cash_breakdown
       FROM trips t JOIN jurisdictions j ON j.id = t.jurisdiction_id
       LEFT JOIN market_settings m ON m.id = t.market_setting_id LEFT JOIN jurisdictions mj ON mj.id = m.jurisdiction_id
       LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users u ON u.id = d.user_id
       LEFT JOIN operators op ON op.code = t.operator_code
      WHERE t.id = ANY($1)`, [ids]);
  return new Map(rows.map((r) => {
    const b = r.breakdown ?? r.cash_breakdown ?? {};
    const remitter: TaxRemitter = isTaxRemitter(r.tax_remitter) ? r.tax_remitter : isTaxRemitter(b.tax_remitter) ? b.tax_remitter : defaultRemitter(r.market);
    const q = r.q && Array.isArray(r.q.taxes) ? r.q : null;
    return [r.id, {
      id: r.id, service_type: r.service_type, market: r.market, operator_code: r.operator_code, operator_name: r.operator_name ?? null, driver_id: r.driver_id, driver_name: r.driver_name,
      tax_remitter: remitter, charged_cents: r.charged_cents,
      // The tip is a payment of its own (kind 'tip'), so the fare's parts leave it out unless chosen at booking.
      parts: q ? { ...chargeParts(q, b), ...(r.promo_discount_cents ? { promo_cents: r.promo_discount_cents } : {}) } : null,
    } satisfies TripInfo];
  }));
}

/** The parts of one captured payment: a tip is all tip; a fare or meter top-up is its share of the final price. */
async function paymentParts(_db: pg.Pool, _trips: Map<string, TripInfo>) {
  return (t: TripInfo, kind: PaymentKind, captured: number): ChargeParts => {
    if (kind === 'tip' || !t.parts) {
      // No itemised price (old rows): keep it all as fare or tip so the totals still add up.
      return {
        fare_cents: kind === 'tip' ? 0 : captured, reg_fees_cents: 0, fare_tax: { GST: 0, QST: 0, HST: 0 }, fee_tax: { GST: 0, QST: 0, HST: 0 },
        tip_cents: kind === 'tip' ? captured : 0, platform_fee_cents: 0, platform_fee_tax: { GST: 0, QST: 0, HST: 0 },
      };
    }
    const g = grossOf(t.parts);
    return g === captured ? t.parts : scaleParts(t.parts, g > 0 ? captured / g : 0, captured);
  };
}

/** Local date of a timestamp (America/Toronto). */
export function localDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function registerAccounting(app: FastifyInstance, deps: { db: pg.Pool; payments: () => PaymentsService | null; defaultRemitter: (market: string) => TaxRemitter }) {
  const { db } = deps;

  /** Parses the query and loads the filtered entries, or answers 400 / 403. */
  async function entries(req: FastifyRequest, reply: FastifyReply): Promise<{ q: z.infer<typeof Query>; f: LedgerFilter; list: LedgerEntry[] } | null> {
    const role = req.auth?.staffRole;
    if (role === 'dispatcher' || role === 'reviewer') { reply.status(403).send({ error: 'role_not_allowed' }); return null; }
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) { reply.status(400).send({ error: 'invalid_period', detail: 'from and to must look like 2026-12-07' }); return null; }
    const q = parsed.data;
    const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
    if (!(days > 0 && days <= MAX_DAYS)) { reply.status(400).send({ error: 'invalid_period', detail: `to must be after from, at most ${MAX_DAYS} days` }); return null; }
    const f: LedgerFilter = { from: q.from, to: q.to, market: q.market ?? null, driver_id: q.driver ?? null, service_type: q.service ?? null };
    return { q, f, list: filterEntries(await loadLedger(db, q.from, q.to, deps.defaultRemitter), f) };
  }
  const sendCsv = (reply: FastifyReply, name: string, body: string) =>
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).send(body);

  app.get('/v1/admin/accounting/summary', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    const s = summarize(e.list, e.q.group);
    if (e.q.format === 'csv') return sendCsv(reply, `sommaire-${e.q.group}-${e.q.from}-${e.q.to}.csv`, summaryCsv(s));
    return { from: e.q.from, to: e.q.to, group: e.q.group, ...s, markets: await markets() };
  });

  app.get('/v1/admin/accounting/ledger', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    if (e.q.format === 'csv') return sendCsv(reply, `grand-livre-${e.q.from}-${e.q.to}.csv`, ledgerCsv(e.list));
    return { from: e.q.from, to: e.q.to, entries: e.list.slice(-2000).reverse(), count: e.list.length };
  });

  app.get('/v1/admin/accounting/journal', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    const lines = journal(e.list);
    if (e.q.format === 'csv') return sendCsv(reply, `journal-${e.q.from}-${e.q.to}.csv`, journalCsv(lines));
    return { from: e.q.from, to: e.q.to, lines: lines.map((l) => ({ ...l, account: l.account.code, account_fr: l.account.fr, account_en: l.account.en })) };
  });

  app.get('/v1/admin/accounting/tax', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    const t = taxRemittance(e.list);
    if (e.q.format === 'csv') {
      return sendCsv(reply, `tps-tvq-${e.q.from}-${e.q.to}.csv`, csv([
        ['ligne', 'qui_remet', 'courses', 'base', 'tps', 'tvq', 'tvh'],
        ...t.lines.map((l) => [l.code, l.transpo_remits ? 'TransPo' : 'chauffeurs', l.trips, dollars(l.base_cents), dollars(l.amounts.GST), dollars(l.amounts.QST), dollars(l.amounts.HST)]),
        ['total_transpo', 'TransPo', '', '', dollars(t.transpo_total.GST), dollars(t.transpo_total.QST), dollars(t.transpo_total.HST)],
        ['redevance', 'TransPo', '', dollars(t.reg_fees_cents), '', '', ''],
      ]));
    }
    return { from: e.q.from, to: e.q.to, ...t };
  });

  app.get('/v1/admin/accounting/drivers', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    const ids = [...new Set(e.list.map((x) => x.driver_id).filter((x): x is string => !!x))];
    const rows = ids.map((id) => { const s = driverStatement(e.list, id); return { driver_id: id, driver_name: s.driver_name, ...s.totals }; })
      .sort((a, b) => b.earned_cents - a.earned_cents);
    if (e.q.format === 'csv') {
      return sendCsv(reply, `chauffeurs-${e.q.from}-${e.q.to}.csv`, csv([
        ['chauffeur', 'courses', 'courses_avant_taxes', 'pourboires', 'frais_transpo', 'tps_frais', 'tvq_frais', 'repris', 'gagne', 'verse', 'retenu', 'echoue', 'du'],
        ...rows.map((r) => [r.driver_name, r.trips, dollars(r.fare_cents), dollars(r.tips_cents), dollars(r.platform_fee_cents), dollars(r.platform_fee_tax.GST), dollars(r.platform_fee_tax.QST),
          dollars(r.refunds_taken_back_cents), dollars(r.earned_cents), dollars(r.paid_out_cents), dollars(r.held_cents), dollars(r.failed_cents), dollars(r.owed_cents)]),
      ]));
    }
    return { from: e.q.from, to: e.q.to, drivers: rows };
  });

  app.get('/v1/admin/accounting/drivers/:id/statement', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.status(404).send({ error: 'driver_not_found' });
    const e = await entries(req, reply); if (!e) return reply;
    const d = (await db.query(
      `SELECT d.id, u.full_name, u.phone_e164 AS phone, u.email, d.gst_hst_number, d.qst_number, j.code AS home
         FROM drivers d JOIN users u ON u.id = d.user_id LEFT JOIN jurisdictions j ON j.id = d.home_jurisdiction_id WHERE d.id = $1`, [id])).rows[0];
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });
    const s = driverStatement(e.list.filter((x) => x.driver_id === id), id);
    // The companies the driver drove for in the period, under their legal names (printed on the statement).
    const codes = [...new Set(e.list.filter((x) => x.driver_id === id && x.operator_code).map((x) => x.operator_code!))];
    const operators = codes.length ? (await db.query(
      `SELECT code, legal_name, address, gst_hst_number, qst_number, neq, ctq_number FROM operators WHERE code = ANY($1) ORDER BY legal_name`, [codes])).rows : [];
    // Quebec drivers on the Quick Method report a flat rate of their tax-included sales.
    const sales = s.totals.fare_cents + s.totals.fare_tax.GST + s.totals.fare_tax.QST;
    const quick = isQuebec(d.home ?? e.q.market ?? '') || s.totals.fare_tax.QST > 0 ? quickMethodAmounts(sales) : null;
    if (e.q.format === 'csv') {
      return sendCsv(reply, `releve-${(d.full_name ?? id).replace(/[^\p{L}\p{N}]+/gu, '-')}-${e.q.from}-${e.q.to}.csv`, csv([
        ['date', 'course', 'service', 'type', 'statut', 'course_avant_taxes', 'taxes_course', 'pourboire', 'frais_transpo', 'taxes_frais_transpo', 'gagne', 'verse'],
        ...s.lines.map((l) => [l.day, l.trip_id, l.service_type, l.payment_kind ? `${l.kind} ${l.payment_kind}` : l.kind, l.status, dollars(l.fare_cents), dollars(l.fare_tax_cents),
          dollars(l.tip_cents), dollars(l.platform_fee_cents), dollars(l.platform_fee_tax_cents), dollars(l.earned_cents), dollars(l.paid_out_cents)]),
      ]));
    }
    return {
      from: e.q.from, to: e.q.to,
      driver: { id: d.id, full_name: d.full_name, phone: d.phone, email: d.email, gst_hst_number: d.gst_hst_number, qst_number: d.qst_number },
      operators,
      ...s, quick_method: quick,
    };
  });

  /** ?account=taxi|parcel: each Stripe account is reconciled on its own (default: the main, taxi account). */
  app.get('/v1/admin/accounting/stripe', async (req, reply) => {
    const e = await entries(req, reply); if (!e) return reply;
    const payments = deps.payments();
    const asked = z.object({ account: z.enum(['taxi', 'parcel']).optional() }).safeParse(req.query);
    const account: StripeAccountKey = payments ? payments.account(asked.success ? asked.data.account : undefined) : 'taxi';
    const gw = payments?.gatewayFor(account);
    if (!gw?.listBalanceTransactions) return reply.status(503).send({ error: 'payments_not_configured' });
    // A day either side, so items near midnight (or a slow webhook) still match.
    const start = new Date(Date.parse(`${e.q.from}T00:00:00Z`) - 2 * 86_400_000);
    const end = new Date(Date.parse(`${e.q.to}T00:00:00Z`) + 2 * 86_400_000);
    let txns;
    try { txns = await gw.listBalanceTransactions(start, end); } catch (err) {
      req.log.warn({ err }, 'accounting: Stripe balance transactions');
      return reply.status(502).send({ error: 'stripe_unreachable' });
    }
    // The Stripe balance is the whole account: reconcile against every market, whatever the filter,
    // but only the money that moved in this account.
    const all = filterEntries(await loadLedger(db, e.q.from, e.q.to, deps.defaultRemitter), { from: e.q.from, to: e.q.to })
      .filter((x) => (x.stripe_account ?? 'taxi') === account);
    const r = reconcile(all, txns, { from: e.q.from, to: e.q.to }, (iso) => localDate(new Date(iso)));
    if (e.q.format === 'csv') {
      return sendCsv(reply, `rapprochement-stripe-${account}-${e.q.from}-${e.q.to}.csv`, csv([
        ['date', 'statut', 'type', 'reference', 'course', 'stripe', 'transpo', 'montant_stripe'],
        ...r.rows.map((x) => [x.day, x.status, x.kind, x.ref, x.trip_id, x.stripe_id, x.transpo_cents == null ? '' : dollars(x.transpo_cents), x.stripe_cents == null ? '' : dollars(x.stripe_cents)]),
      ]));
    }
    return { from: e.q.from, to: e.q.to, provider: gw.name, account, accounts: payments!.accountInfo().map(({ publishable_key: _pk, ...a }) => a), ...r };
  });

  async function markets() {
    return (await db.query(`SELECT DISTINCT j.code FROM market_settings m JOIN jurisdictions j ON j.id = m.jurisdiction_id ORDER BY j.code`)).rows.map((r) => r.code as string);
  }
}
