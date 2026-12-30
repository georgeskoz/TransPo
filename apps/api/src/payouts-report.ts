import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';

/**
 * GET /v1/admin/reports/payouts?from=2026-12-07&to=2026-12-14[&format=csv]
 * What each driver earned in a period (local dates, Gatineau/Ottawa time, end exclusive) from in-app
 * payments, and where that money is: sent to their bank account, held (payout setup not finished) or failed.
 * Also every failed transfer, whatever its date, so staff can fix and retry them.
 * With separate Stripe accounts for rides and deliveries, a driver has one row per account they earned
 * through (stripe_account), since each is paid from its own balance; &account=taxi|parcel keeps one.
 * Behind the /v1/admin/ staff check.
 */
const TZ = 'America/Toronto';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;

export interface PayoutRow {
  driver_id: string; full_name: string | null; phone: string | null;
  /** The Stripe account the money was paid from: 'taxi' (main) or 'parcel'. */
  stripe_account: 'taxi' | 'parcel';
  trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number; reversed_cents: number; cash_offset_cents: number;
  sent_cents: number; held_cents: number; failed_cents: number;
  payouts_ready: boolean; requirements_due: string[];
}

export function registerPayoutsReport(app: FastifyInstance, deps: { db: pg.Pool; accounts?: () => { key: string; label: string | null; services: string[] }[] }) {
  const { db } = deps;

  app.get('/v1/admin/reports/payouts', async (req, reply) => {
    const q = z.object({
      from: z.string().regex(DAY), to: z.string().regex(DAY), format: z.enum(['json', 'csv']).default('json'),
      account: z.enum(['taxi', 'parcel']).optional(),
    }).safeParse(req.query);
    if (!q.success) return reply.status(400).send({ error: 'invalid_period', detail: 'from and to must look like 2026-12-07' });
    const { from, to, format, account } = q.data;
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days > 0 && days <= MAX_DAYS)) return reply.status(400).send({ error: 'invalid_period', detail: `to must be after from, at most ${MAX_DAYS} days` });

    const [rows, failed] = await Promise.all([
      db.query(
        `SELECT d.id AS driver_id, u.full_name, u.phone_e164 AS phone, p.stripe_account,
                count(DISTINCT t.trip_id)::int AS trips,
                coalesce(sum(t.amount_cents), 0)::int AS earned_cents,
                coalesce(sum(coalesce((t.breakdown->>'tip_cents')::int, 0)), 0)::int AS tips_cents,
                coalesce(sum(coalesce((t.breakdown->>'tax_cents')::int, 0)), 0)::int AS tax_cents,
                coalesce(sum(coalesce((t.breakdown->>'platform_fee_cents')::int, 0)), 0)::int AS fee_cents,
                coalesce(sum(t.reversed_cents), 0)::int AS reversed_cents,
                coalesce(sum(t.cash_offset_cents), 0)::int AS cash_offset_cents,
                coalesce(sum(t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0)) FILTER (WHERE t.status = 'sent'), 0)::int AS sent_cents,
                coalesce(sum(t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0)) FILTER (WHERE t.status = 'held'), 0)::int AS held_cents,
                coalesce(sum(t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0)) FILTER (WHERE t.status = 'failed'), 0)::int AS failed_cents,
                coalesce(a.payouts_enabled AND a.transfers_active, false) AS payouts_ready,
                coalesce(a.requirements_due, '{}') AS requirements_due
           FROM driver_transfers t
           JOIN payments p ON p.id = t.payment_id
           JOIN drivers d ON d.id = t.driver_id JOIN users u ON u.id = d.user_id
           LEFT JOIN driver_payout_accounts a ON a.driver_id = d.id AND a.stripe_account = p.stripe_account
          WHERE t.created_at >= ($1::date::timestamp AT TIME ZONE '${TZ}') AND t.created_at < ($2::date::timestamp AT TIME ZONE '${TZ}')
            AND ($3::text IS NULL OR p.stripe_account = $3)
          GROUP BY d.id, u.full_name, u.phone_e164, p.stripe_account, a.payouts_enabled, a.transfers_active, a.requirements_due
          ORDER BY earned_cents DESC`, [from, to, account ?? null]),
      db.query(
        `SELECT t.id, t.trip_id, t.driver_id, u.full_name, (t.amount_cents - t.reversed_cents - COALESCE(t.cash_offset_cents, 0))::int AS amount_cents, t.created_at, p.kind, p.stripe_account
           FROM driver_transfers t JOIN payments p ON p.id = t.payment_id
           JOIN drivers d ON d.id = t.driver_id JOIN users u ON u.id = d.user_id
          WHERE t.status = 'failed' AND ($1::text IS NULL OR p.stripe_account = $1) ORDER BY t.created_at DESC LIMIT 200`, [account ?? null]),
    ]);
    const drivers = rows.rows as PayoutRow[];
    const keys = ['trips', 'earned_cents', 'tips_cents', 'tax_cents', 'fee_cents', 'reversed_cents', 'cash_offset_cents', 'sent_cents', 'held_cents', 'failed_cents'] as const;
    const totals = Object.fromEntries(keys.map((k) => [k, drivers.reduce((s, r) => s + r[k], 0)])) as Record<(typeof keys)[number], number>;

    if (format === 'csv') {
      const m = (c: number) => (c / 100).toFixed(2);
      const cell = (v: string | number) => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [
        ['chauffeur', 'telephone', 'compte_stripe', 'courses', 'gagne', 'pourboires', 'taxes', 'frais_plateforme', 'repris', 'envoye', 'retenu', 'echoue', 'versements_actifs', 'garde_comptant'],
        ...drivers.map((r) => [r.full_name ?? '', r.phone ?? '', r.stripe_account, r.trips, m(r.earned_cents), m(r.tips_cents), m(r.tax_cents), m(r.fee_cents), m(r.reversed_cents), m(r.sent_cents), m(r.held_cents), m(r.failed_cents), r.payouts_ready ? 'oui' : 'non', m(r.cash_offset_cents)]),
      ];
      return reply.header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="versements-${from}-${to}.csv"`)
        .send('﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n');
    }
    return { from, to, drivers, totals, failed: failed.rows, accounts: deps.accounts?.() ?? [] };
  });
}
