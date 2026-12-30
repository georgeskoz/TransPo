import { describe, expect, it } from 'vitest';
import {
  cashEntry, chargeEntry, chargeParts, driverShare, driverStatement, fareTaxes, journal, payoutEntry, platformFeeTaxes, quote, reconcile, refundEntry,
  reversalEntry, summarize, taxRemittance, type LedgerEntry,
} from '../src/index';
import { CTQ_DAY, QC_TAX } from '../src/presets';

const q = quote(CTQ_DAY, QC_TAX, { service_type: 'taxi', operator_type: 'taxi', distance_m: 10_000, wait_seconds: 120, platform_fee_rate: 0.25 });
const base = (remitter: 'driver' | 'agent') => ({ trip_id: 't1', service_type: 'taxi' as const, market: 'CA-QC', operator_code: 'PROTAXI', driver_id: 'd1', driver_name: 'Dana', tax_remitter: remitter });

function settled(remitter: 'driver' | 'agent') {
  const share = driverShare(q, QC_TAX, remitter, { feeTax: true });
  const ft = fareTaxes(q, QC_TAX);
  const breakdown = { ...share, platform_fee_cents: q.driver_payout.platform_fee_cents, fare_gst_cents: ft.gst_cents, fare_qst_cents: ft.qst_cents };
  return { share, parts: chargeParts(q, breakdown) };
}

describe('GST/QST on TransPo fee', () => {
  it('adds GST 5 % and QST 9.975 % on the fee, taken from the driver', () => {
    const fee = q.driver_payout.platform_fee_cents;
    expect(fee).toBeGreaterThan(0);
    const t = platformFeeTaxes(fee, QC_TAX);
    expect(t.GST).toBe(Math.round(fee * 0.05));
    expect(t.QST).toBe(Math.round(fee * 0.09975));
    const without = driverShare(q, QC_TAX, 'driver');
    const withTax = driverShare(q, QC_TAX, 'driver', { feeTax: true });
    expect(without.platform_fee_tax_cents).toBe(0);
    expect(withTax.amount_cents).toBe(without.amount_cents - t.GST! - t.QST!);
  });
});

describe('ledger entries', () => {
  it('splits a charge into parts that add up to what the card paid, with the driver share settlement used', () => {
    for (const r of ['driver', 'agent'] as const) {
      const { share, parts } = settled(r);
      const e = chargeEntry(base(r), { id: 'p1', at: '2026-12-08T20:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_1', parts });
      expect(e.gross_cents).toBe(q.total_cents);
      expect(e.reg_fees_cents).toBe(90);
      expect(e.driver_cents).toBe(share.amount_cents);
    }
  });

  it('a cash ride: no money in, the driver owes TransPo its part, and the journal balances', () => {
    for (const r of ['driver', 'agent'] as const) {
      const { share, parts } = settled(r);
      const e = cashEntry(base(r), { id: 't1', at: '2026-12-08T20:00:00Z', day: '2026-12-08', parts });
      expect(e).toMatchObject({ gross_cents: 0, driver_cents: share.amount_cents - q.total_cents, platform_fee_cents: q.driver_payout.platform_fee_cents });
      const j = journal([e]);
      expect(j.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)).toBe(0);
      expect(j.find((l) => l.account.code === '2100')?.debit_cents).toBe(q.total_cents - share.amount_cents);
      expect(reconcile([e], [], { from: '2026-12-08', to: '2026-12-09' }, () => '2026-12-08').rows).toEqual([]);
    }
  });

  it('a promo code: the card pays less, the driver share is the same, TransPo pays it and the journal balances', () => {
    for (const r of ['driver', 'agent'] as const) {
      const { share, parts } = settled(r);
      const promo = Math.min(500, q.driver_payout.platform_fee_cents);
      const b = base(r);
      const e = chargeEntry(b, { id: 'p2', at: '2026-12-08T20:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_2', parts: { ...parts, promo_cents: promo } });
      expect(e.gross_cents).toBe(q.total_cents - promo);
      expect(e.driver_cents).toBe(share.amount_cents);
      expect(e.promo_cents).toBe(promo);
      const j = journal([e]);
      expect(j.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)).toBe(0);
      expect(j.find((l) => l.account.code === '5200')?.debit_cents).toBe(promo);
      const sum = summarize([e], 'day').total;
      expect(sum.transpo_net_cents).toBe(q.driver_payout.platform_fee_cents - promo);
      // A full refund of a promo ride gives back what the card paid, and the promo cost with it.
      const back = refundEntry(b, { id: 'r2', at: '2026-12-09T15:00:00Z', day: '2026-12-09', payment_kind: 'fare', status: 'succeeded', stripe_id: 're_2', amount_cents: e.gross_cents, reversal_cents: share.amount_cents, charge: { ...parts, promo_cents: promo } });
      expect(back.promo_cents).toBe(-promo);
      expect(journal([back]).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)).toBe(0);
    }
  });

  it('a partial refund takes back the same share of every part, and the journal always balances', () => {
    const { parts, share } = settled('driver');
    const b = base('driver');
    const charge = chargeEntry(b, { id: 'p1', at: '2026-12-08T20:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_1', parts });
    const half = Math.round(q.total_cents / 2);
    const refund = refundEntry(b, { id: 'r1', at: '2026-12-09T15:00:00Z', day: '2026-12-09', payment_kind: 'fare', status: 'succeeded', stripe_id: 're_1', amount_cents: half, reversal_cents: 500, charge: parts });
    expect(refund.gross_cents).toBe(-half);
    expect(refund.driver_cents).toBe(-500);
    expect(refund.absorbed_cents).toBeGreaterThan(0);
    const payout = payoutEntry(b, { id: 'x1', at: '2026-12-08T20:00:01Z', day: '2026-12-08', status: 'sent', stripe_id: 'tr_1', amount_cents: share.amount_cents, payment_kind: 'fare' });
    const rev = reversalEntry(b, { id: 'r1', at: '2026-12-09T15:00:00Z', day: '2026-12-09', transfer_stripe_id: 'tr_1', amount_cents: 500 });
    const all: LedgerEntry[] = [charge, refund, payout, rev];
    const j = journal(all);
    for (const ref of new Set(j.map((l) => l.ref))) {
      const ls = j.filter((l) => l.ref === ref);
      expect(ls.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)).toBe(0);
    }

    const sum = summarize(all, 'day');
    expect(sum.rows.map((r) => r.period)).toEqual(['2026-12-08', '2026-12-09']);
    expect(sum.total.net_sales_cents).toBe(q.total_cents - half);
    expect(sum.total.paid_out_cents).toBe(share.amount_cents - 500);
    expect(sum.total.trips).toBe(1);

    const st = driverStatement(all, 'd1');
    expect(st.totals.earned_cents).toBe(share.amount_cents - 500);
    expect(st.totals.owed_cents).toBe(0);
    expect(st.totals.refunds_taken_back_cents).toBe(500);
  });

  it('remittance: TransPo files tax on the redevance and on its fee; fare tax by whoever the mode says', () => {
    const d = settled('driver');
    const a = settled('agent');
    const e1 = chargeEntry(base('driver'), { id: 'p1', at: '2026-12-08T20:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_1', parts: d.parts });
    const e2 = chargeEntry({ ...base('agent'), trip_id: 't2' }, { id: 'p2', at: '2026-12-08T21:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_2', parts: a.parts });
    const r = taxRemittance([e1, e2]);
    const line = (c: string) => r.lines.find((l) => l.code === c)!;
    expect(line('fare_driver').amounts.QST).toBe(d.parts.fare_tax.QST);
    expect(line('fare_transpo').amounts.QST).toBe(a.parts.fare_tax.QST);
    expect(line('reg_fees').base_cents).toBe(180);
    expect(line('platform_fee').amounts.GST).toBe(d.parts.platform_fee_tax.GST * 2);
    expect(r.transpo_total.QST).toBe(a.parts.fare_tax.QST + d.parts.fee_tax.QST * 2 + d.parts.platform_fee_tax.QST * 2);
    expect(r.reg_fees_cents).toBe(180);
  });

  it('reconciles with Stripe: matches, differences and unknown items', () => {
    const { parts, share } = settled('driver');
    const b = base('driver');
    const entries = [
      chargeEntry(b, { id: 'p1', at: '2026-12-08T20:00:00Z', day: '2026-12-08', payment_kind: 'fare', status: 'captured', stripe_id: 'ch_1', parts }),
      payoutEntry(b, { id: 'x1', at: '2026-12-08T20:00:01Z', day: '2026-12-08', status: 'sent', stripe_id: 'tr_1', amount_cents: share.amount_cents, payment_kind: 'fare' }),
      chargeEntry({ ...b, trip_id: 't3' }, { id: 'p3', at: '2026-12-08T22:00:00Z', day: '2026-12-08', payment_kind: 'tip', status: 'captured', stripe_id: 'ch_3', parts: { ...parts, fare_cents: 0, reg_fees_cents: 0, fare_tax: { GST: 0, QST: 0, HST: 0 }, fee_tax: { GST: 0, QST: 0, HST: 0 }, tip_cents: 300, platform_fee_cents: 0, platform_fee_tax: { GST: 0, QST: 0, HST: 0 } } }),
    ];
    const at = '2026-12-08T20:00:00Z';
    const r = reconcile(entries, [
      { id: 'txn_1', type: 'charge', source_id: 'ch_1', amount_cents: q.total_cents, fee_cents: 80, net_cents: q.total_cents - 80, created: at },
      { id: 'txn_2', type: 'transfer', source_id: 'tr_1', amount_cents: -share.amount_cents, fee_cents: 0, net_cents: -share.amount_cents, created: at },
      { id: 'txn_3', type: 'charge', source_id: 'ch_3', amount_cents: 299, fee_cents: 39, net_cents: 260, created: at },
      { id: 'txn_4', type: 'charge', source_id: 'ch_zzz', amount_cents: 1000, fee_cents: 59, net_cents: 941, created: at },
      { id: 'txn_5', type: 'payout', source_id: 'po_1', amount_cents: -5000, fee_cents: 0, net_cents: -5000, created: at },
      { id: 'txn_6', type: 'adjustment', source_id: 'du_1', amount_cents: -1500, fee_cents: 1500, net_cents: -3000, created: at },
    ], { from: '2026-12-08', to: '2026-12-09' }, (s) => s.slice(0, 10));
    expect(r.counts).toMatchObject({ ok: 2, amount_differs: 1, missing_in_transpo: 1 });
    expect(r.stripe_fees_cents).toBe(80 + 39 + 59 + 1500);
    expect(r.bank_payouts_cents).toBe(5000);
    expect(r.other).toHaveLength(1);
  });
});
