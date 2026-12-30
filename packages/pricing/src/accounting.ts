/**
 * Accounting for the admin portal (Comptabilité): every money event of a period as ledger entries,
 * and the reports built from them: daily / monthly summaries, the GST/QST remittance, driver
 * earnings statements, the double-entry journal and the reconciliation against Stripe.
 *
 * Pure functions: the API builds the entries from the database (apps/api/src/accounting.ts) and the
 * portal's demo mode builds them from its sample trips, then both use the same reports.
 *
 * Money is integer cents, signed from TransPo's point of view: a charge is positive, a refund
 * negative; a payout to a driver is positive in paid_out_cents, a reversal negative.
 */
import { roundCents } from './quote';
import type { TaxRemitter } from './settle';

export type TaxCode = 'GST' | 'QST' | 'HST';
export const TAX_CODES: readonly TaxCode[] = ['GST', 'QST', 'HST'];
export type TaxAmounts = Record<TaxCode, number>;
export const noTax = (): TaxAmounts => ({ GST: 0, QST: 0, HST: 0 });
const addTax = (a: TaxAmounts, b: TaxAmounts, sign = 1): TaxAmounts => ({ GST: a.GST + sign * b.GST, QST: a.QST + sign * b.QST, HST: a.HST + sign * b.HST });
const taxSum = (t: TaxAmounts) => t.GST + t.QST + t.HST;

export type LedgerKind = 'charge' | 'refund' | 'payout' | 'payout_reversal';
/** 'cash': a ride paid in cash to the driver (see cashEntry). */
export type PaymentKind = 'fare' | 'fare_extra' | 'tip' | 'cash';

export interface LedgerEntry {
  /** Unique per event: charge:<payment id>, cash:<trip id>, refund:<refund id>, payout:<transfer id>, reversal:<refund id>. */
  id: string;
  /** When the money moved (ISO). */
  at: string;
  /** Local date (America/Toronto), YYYY-MM-DD. */
  day: string;
  kind: LedgerKind;
  payment_kind: PaymentKind | null;
  trip_id: string;
  service_type: 'taxi' | 'parcel';
  /** Market code (CA-QC, CA-ON-OTTAWA...) or 'default'. */
  market: string;
  operator_code: string | null;
  /** The operator's legal name (shown instead of the code). */
  operator_name?: string | null;
  driver_id: string | null;
  driver_name: string | null;
  tax_remitter: TaxRemitter;
  /** captured / succeeded / pending / failed (charges, refunds); sent / held / failed (payouts). */
  status: string;
  /**
   * The Stripe account the money moved in: 'taxi' (the main account) or 'parcel' (the separate
   * deliveries account). Missing on old rows = 'taxi'. Each account is reconciled on its own.
   */
  stripe_account?: 'taxi' | 'parcel';
  /** Stripe id the entry matches: charge (ch_), refund (re_), transfer (tr_; for a reversal, the transfer reversed). */
  stripe_id: string | null;
  /** What the rider's card was charged (+) or refunded (-). 0 for payouts. */
  gross_cents: number;
  /** Fare and surcharges before tax. */
  fare_cents: number;
  /** Regulatory fees before tax (Quebec redevance), collected and remitted by TransPo. */
  reg_fees_cents: number;
  /** Sales tax on the fare (remitted by the driver when tax_remitter is 'driver', else by TransPo). */
  fare_tax: TaxAmounts;
  /** Sales tax on the regulatory fees (always TransPo). */
  fee_tax: TaxAmounts;
  tip_cents: number;
  /** TransPo's platform fee (its revenue). */
  platform_fee_cents: number;
  /** GST/QST TransPo charges the driver on its fee, taken from the driver's share; TransPo remits it. */
  platform_fee_tax: TaxAmounts;
  /** The driver's share earned (+) or taken back from them by a refund (-). */
  driver_cents: number;
  /** Refunds: the part of the driver's share TransPo paid for itself (not taken back from the driver). */
  absorbed_cents: number;
  /** Payouts: sent to the driver's Stripe account (+), reversed (-). Held and failed payouts are still owed. */
  paid_out_cents: number;
  /** Promo code discount on a charge (+, refunds -): paid by TransPo, the driver's share doesn't change. */
  promo_cents: number;
}

// ---------------------------------------------------------------------------------------------- building

/** What a captured payment is made of, from the trip's final price (see chargeParts). */
export interface ChargeParts {
  fare_cents: number; reg_fees_cents: number; fare_tax: TaxAmounts; fee_tax: TaxAmounts; tip_cents: number;
  platform_fee_cents: number; platform_fee_tax: TaxAmounts;
  /** Promo code discount taken off what the rider paid (TransPo's cost). */
  promo_cents?: number;
}

/**
 * Splits a trip's final price (stored Quote and the transfer breakdown) into the parts the ledger
 * keeps. Fare tax comes from the breakdown when it has it (fare_gst_cents...), else tax on the
 * regulatory fees is worked out at the statutory rate and the rest is fare tax.
 */
export function chargeParts(
  q: { fare_cents: number; surcharges: { amount_cents: number }[]; fees: { code: string; amount_cents: number; taxes?: Record<string, number> }[]; taxes: { code: string; amount_cents: number }[]; tip_cents: number; driver_payout: { platform_fee_cents: number } },
  breakdown: Record<string, unknown> | null | undefined,
): ChargeParts {
  const b = breakdown ?? {};
  const fare = q.fare_cents + q.surcharges.reduce((s, x) => s + x.amount_cents, 0);
  const fees = q.fees.reduce((s, x) => s + x.amount_cents, 0);
  const fare_tax = noTax(); const fee_tax = noTax();
  for (const t of q.taxes) {
    const code = t.code as TaxCode;
    if (!TAX_CODES.includes(code)) continue;
    const stored = b[`fare_${code.toLowerCase()}_cents`];
    const feePart = typeof stored === 'number' ? Math.max(0, t.amount_cents - stored) : Math.min(t.amount_cents,
      roundCents(q.fees.reduce((s, x) => s + (x.taxes ? 0 : x.amount_cents), 0) * STATUTORY[code]) + q.fees.reduce((s, x) => s + (x.taxes?.[code] ?? 0), 0));
    fee_tax[code] += feePart;
    fare_tax[code] += t.amount_cents - feePart;
  }
  const pft = (b.platform_fee_taxes ?? {}) as Partial<TaxAmounts>;
  return {
    fare_cents: fare, reg_fees_cents: fees, fare_tax, fee_tax, tip_cents: q.tip_cents,
    platform_fee_cents: q.driver_payout.platform_fee_cents,
    platform_fee_tax: { GST: pft.GST ?? 0, QST: pft.QST ?? 0, HST: pft.HST ?? 0 },
  };
}
const STATUTORY: TaxAmounts = { GST: 0.05, QST: 0.09975, HST: 0.13 };

/** The driver's share of a set of parts (what settlement transfers). */
export function driverPart(p: ChargeParts, remitter: TaxRemitter): number {
  return p.fare_cents - p.platform_fee_cents - taxSum(p.platform_fee_tax) + p.tip_cents + (remitter === 'driver' ? taxSum(p.fare_tax) : 0);
}

/**
 * Scales parts to a share of them (a fare_extra charge, a partial refund), so that the scaled parts
 * still add up to exactly `targetGross` (the rounding cent goes to the fare).
 */
export function scaleParts(p: ChargeParts, ratio: number, targetGross: number): ChargeParts {
  const r = (n: number) => roundCents(n * ratio);
  const rt = (t: TaxAmounts): TaxAmounts => ({ GST: r(t.GST), QST: r(t.QST), HST: r(t.HST) });
  const out: ChargeParts = {
    fare_cents: 0, reg_fees_cents: r(p.reg_fees_cents), fare_tax: rt(p.fare_tax), fee_tax: rt(p.fee_tax), tip_cents: r(p.tip_cents),
    platform_fee_cents: r(p.platform_fee_cents), platform_fee_tax: rt(p.platform_fee_tax),
    ...(p.promo_cents ? { promo_cents: r(p.promo_cents) } : {}),
  };
  out.fare_cents = targetGross - out.reg_fees_cents - taxSum(out.fare_tax) - taxSum(out.fee_tax) - out.tip_cents + (out.promo_cents ?? 0);
  return out;
}

/** What the rider paid: the price less any promo discount. */
export const grossOf = (p: ChargeParts) => p.fare_cents + p.reg_fees_cents + taxSum(p.fare_tax) + taxSum(p.fee_tax) + p.tip_cents - (p.promo_cents ?? 0);

type Base = Pick<LedgerEntry, 'trip_id' | 'service_type' | 'market' | 'operator_code' | 'operator_name' | 'driver_id' | 'driver_name' | 'tax_remitter' | 'stripe_account'>;
const zero = { gross_cents: 0, fare_cents: 0, reg_fees_cents: 0, fare_tax: noTax(), fee_tax: noTax(), tip_cents: 0, platform_fee_cents: 0, platform_fee_tax: noTax(), driver_cents: 0, absorbed_cents: 0, paid_out_cents: 0, promo_cents: 0 };

/** A captured payment as a ledger entry. */
export function chargeEntry(base: Base, e: { id: string; at: string; day: string; payment_kind: PaymentKind; status: string; stripe_id: string | null; parts: ChargeParts }): LedgerEntry {
  const p = e.parts;
  return {
    ...base, ...zero, id: `charge:${e.id}`, at: e.at, day: e.day, kind: 'charge', payment_kind: e.payment_kind, status: e.status, stripe_id: e.stripe_id,
    gross_cents: grossOf(p), fare_cents: p.fare_cents, reg_fees_cents: p.reg_fees_cents, fare_tax: p.fare_tax, fee_tax: p.fee_tax, tip_cents: p.tip_cents,
    platform_fee_cents: p.platform_fee_cents, platform_fee_tax: p.platform_fee_tax, driver_cents: driverPart(p, base.tax_remitter),
    promo_cents: p.promo_cents ?? 0,
  };
}

/**
 * A ride paid in cash: no money reaches TransPo, but the driver owes it its part of the fare (fee and the
 * tax on it, regulatory fees, the fare's tax when TransPo files it). gross is 0 and driver_cents is that
 * part, negative; it is settled by the driver's next payouts being smaller. No Stripe id to match
 * ('succeeded', so the Stripe reconciliation leaves it out).
 */
export function cashEntry(base: Base, e: { id: string; at: string; day: string; parts: ChargeParts }): LedgerEntry {
  const c = chargeEntry(base, { ...e, payment_kind: 'cash', status: 'succeeded', stripe_id: null });
  return { ...c, id: `cash:${e.id}`, gross_cents: 0, driver_cents: c.driver_cents - c.gross_cents };
}

/**
 * A refund as a ledger entry: the same share of every part of the charge as the refund is of it,
 * negative. reversal_cents is what was taken back from the driver; the rest of their share of the
 * refund is TransPo's cost (absorbed).
 */
export function refundEntry(base: Base, e: { id: string; at: string; day: string; payment_kind: PaymentKind; status: string; stripe_id: string | null; amount_cents: number; reversal_cents: number; charge: ChargeParts }): LedgerEntry {
  const g = grossOf(e.charge);
  const p = scaleParts(e.charge, g > 0 ? e.amount_cents / g : 0, e.amount_cents);
  const driverShare = driverPart(p, base.tax_remitter);
  const neg = (t: TaxAmounts): TaxAmounts => ({ GST: -t.GST, QST: -t.QST, HST: -t.HST });
  return {
    ...base, ...zero, id: `refund:${e.id}`, at: e.at, day: e.day, kind: 'refund', payment_kind: e.payment_kind, status: e.status, stripe_id: e.stripe_id,
    gross_cents: -e.amount_cents, fare_cents: -p.fare_cents, reg_fees_cents: -p.reg_fees_cents, fare_tax: neg(p.fare_tax), fee_tax: neg(p.fee_tax), tip_cents: -p.tip_cents,
    platform_fee_cents: -p.platform_fee_cents, platform_fee_tax: neg(p.platform_fee_tax), promo_cents: -(p.promo_cents ?? 0),
    driver_cents: -e.reversal_cents, absorbed_cents: driverShare - e.reversal_cents,
  };
}

export function payoutEntry(base: Base, e: { id: string; at: string; day: string; status: 'sent' | 'held' | 'failed'; stripe_id: string | null; amount_cents: number; payment_kind: PaymentKind | null }): LedgerEntry {
  return { ...base, ...zero, id: `payout:${e.id}`, at: e.at, day: e.day, kind: 'payout', payment_kind: e.payment_kind, status: e.status, stripe_id: e.stripe_id, paid_out_cents: e.amount_cents };
}

export function reversalEntry(base: Base, e: { id: string; at: string; day: string; transfer_stripe_id: string | null; amount_cents: number }): LedgerEntry {
  return { ...base, ...zero, id: `reversal:${e.id}`, at: e.at, day: e.day, kind: 'payout_reversal', payment_kind: null, status: 'succeeded', stripe_id: e.transfer_stripe_id, paid_out_cents: -e.amount_cents };
}

// ---------------------------------------------------------------------------------------------- filters

export interface LedgerFilter { from: string; to: string; market?: string | null; driver_id?: string | null; service_type?: 'taxi' | 'parcel' | null }

/** Market filter: 'CA-QC' also matches CA-QC-GATINEAU... */
export function inMarket(market: string, wanted: string | null | undefined) {
  return !wanted || market === wanted || market.startsWith(`${wanted}-`);
}

export function filterEntries(entries: LedgerEntry[], f: LedgerFilter): LedgerEntry[] {
  return entries.filter((e) => e.day >= f.from && e.day < f.to && inMarket(e.market, f.market)
    && (!f.driver_id || e.driver_id === f.driver_id) && (!f.service_type || e.service_type === f.service_type));
}

// ---------------------------------------------------------------------------------------------- summaries

export interface SummaryRow {
  /** Day (YYYY-MM-DD) or month (YYYY-MM). */
  period: string;
  trips: number;
  charged_cents: number; refunded_cents: number; net_sales_cents: number;
  fare_cents: number; reg_fees_cents: number; gst_cents: number; qst_cents: number; hst_cents: number; tips_cents: number;
  platform_fee_cents: number; platform_fee_tax_cents: number; absorbed_cents: number;
  /** Promo code discounts TransPo paid (comes off its net revenue). */
  promo_cents: number;
  driver_earned_cents: number; paid_out_cents: number; held_cents: number; failed_cents: number;
  /** TransPo's own revenue: platform fee after refunds, less refunds it absorbed and promo discounts (before Stripe's fees). */
  transpo_net_cents: number;
}

const SUM_KEYS = ['trips', 'charged_cents', 'refunded_cents', 'net_sales_cents', 'fare_cents', 'reg_fees_cents', 'gst_cents', 'qst_cents', 'hst_cents', 'tips_cents',
  'platform_fee_cents', 'platform_fee_tax_cents', 'absorbed_cents', 'promo_cents', 'driver_earned_cents', 'paid_out_cents', 'held_cents', 'failed_cents', 'transpo_net_cents'] as const;

function emptyRow(period: string): SummaryRow {
  return Object.fromEntries([['period', period], ...SUM_KEYS.map((k) => [k, 0])]) as unknown as SummaryRow;
}

/** Money per day or per month (only successful charges and refunds; payouts by status). */
export function summarize(entries: LedgerEntry[], group: 'day' | 'month'): { rows: SummaryRow[]; total: SummaryRow } {
  const by = new Map<string, SummaryRow & { _trips: Set<string> }>();
  for (const e of entries) {
    const key = group === 'day' ? e.day : e.day.slice(0, 7);
    const r = by.get(key) ?? Object.assign(emptyRow(key), { _trips: new Set<string>() });
    addEntry(r, e, r._trips);
    by.set(key, r);
  }
  const rows = [...by.values()].sort((a, b) => a.period.localeCompare(b.period)).map(({ _trips, ...r }) => ({ ...r, trips: _trips.size }));
  const total = emptyRow('total');
  const all = new Set<string>();
  for (const e of entries) addEntry(total, e, all);
  total.trips = all.size;
  return { rows, total };
}

function addEntry(r: SummaryRow, e: LedgerEntry, trips: Set<string>) {
  if (e.kind === 'charge' || e.kind === 'refund') {
    if (!['captured', 'succeeded', 'pending'].includes(e.status)) return;
    if (e.kind === 'charge') { r.charged_cents += e.gross_cents; if (e.payment_kind !== 'tip') trips.add(e.trip_id); } else r.refunded_cents -= e.gross_cents;
    r.net_sales_cents += e.gross_cents;
    r.fare_cents += e.fare_cents; r.reg_fees_cents += e.reg_fees_cents; r.tips_cents += e.tip_cents;
    r.gst_cents += e.fare_tax.GST + e.fee_tax.GST; r.qst_cents += e.fare_tax.QST + e.fee_tax.QST; r.hst_cents += e.fare_tax.HST + e.fee_tax.HST;
    r.platform_fee_cents += e.platform_fee_cents; r.platform_fee_tax_cents += taxSum(e.platform_fee_tax);
    r.absorbed_cents += e.absorbed_cents; r.driver_earned_cents += e.driver_cents;
    r.promo_cents += e.promo_cents;
    r.transpo_net_cents += e.platform_fee_cents - e.absorbed_cents - e.promo_cents;
  } else if (e.kind === 'payout') {
    if (e.status === 'sent') r.paid_out_cents += e.paid_out_cents;
    else if (e.status === 'held') r.held_cents += e.paid_out_cents;
    else r.failed_cents += e.paid_out_cents;
  } else r.paid_out_cents += e.paid_out_cents;
}

// ---------------------------------------------------------------------------------------------- GST/QST remittance

export interface TaxLine {
  code: 'fare_transpo' | 'fare_driver' | 'reg_fees' | 'platform_fee';
  /** Per tax: collected net of refunds in the period. */
  amounts: TaxAmounts;
  /** TransPo files it (true) or each driver does (false, shown for information). */
  transpo_remits: boolean;
  trips: number;
  base_cents: number;
}

/**
 * What TransPo must remit for the period (GST to the CRA through Revenu Québec, QST to Revenu
 * Québec; HST to the CRA), net of refunds, and what the drivers remit themselves (information).
 * Input tax credits on TransPo's own purchases are not included: the accountant adds them.
 */
export function taxRemittance(entries: LedgerEntry[]) {
  const ok = entries.filter((e) => (e.kind === 'charge' || e.kind === 'refund') && ['captured', 'succeeded', 'pending'].includes(e.status));
  const line = (code: TaxLine['code'], transpo: boolean): TaxLine & { _t: Set<string> } => ({ code, amounts: noTax(), transpo_remits: transpo, trips: 0, base_cents: 0, _t: new Set() });
  const L = { fare_transpo: line('fare_transpo', true), fare_driver: line('fare_driver', false), reg_fees: line('reg_fees', true), platform_fee: line('platform_fee', true) };
  for (const e of ok) {
    const fareLine = e.tax_remitter === 'driver' ? L.fare_driver : L.fare_transpo;
    if (taxSum(e.fare_tax) !== 0 || e.fare_cents !== 0) { fareLine.amounts = addTax(fareLine.amounts, e.fare_tax); fareLine.base_cents += e.fare_cents; if (taxSum(e.fare_tax)) fareLine._t.add(e.trip_id); }
    if (e.reg_fees_cents !== 0) { L.reg_fees.amounts = addTax(L.reg_fees.amounts, e.fee_tax); L.reg_fees.base_cents += e.reg_fees_cents; L.reg_fees._t.add(e.trip_id); }
    if (taxSum(e.platform_fee_tax) !== 0) { L.platform_fee.amounts = addTax(L.platform_fee.amounts, e.platform_fee_tax); L.platform_fee.base_cents += e.platform_fee_cents; L.platform_fee._t.add(e.trip_id); }
  }
  const lines = Object.values(L).map(({ _t, ...l }) => ({ ...l, trips: _t.size }));
  const transpo = lines.filter((l) => l.transpo_remits).reduce((s, l) => addTax(s, l.amounts), noTax());
  const drivers = lines.filter((l) => !l.transpo_remits).reduce((s, l) => addTax(s, l.amounts), noTax());
  const regFees = lines.find((l) => l.code === 'reg_fees')!;
  return {
    lines,
    /** Per tax, what TransPo files for the period. */
    transpo_total: transpo,
    /** Per tax, what drivers collected through TransPo and file themselves. */
    drivers_total: drivers,
    /** The Quebec redevance itself (not a tax), remitted with the GST/QST on it. */
    reg_fees_cents: regFees.base_cents,
  };
}

// ---------------------------------------------------------------------------------------------- driver statements

export interface StatementLine {
  day: string; trip_id: string; service_type: 'taxi' | 'parcel'; kind: LedgerKind; payment_kind: PaymentKind | null; status: string;
  fare_cents: number; fare_tax_cents: number; tip_cents: number; platform_fee_cents: number; platform_fee_tax_cents: number;
  earned_cents: number; paid_out_cents: number;
}

/** One driver's earnings for a period: every ride, the TransPo fee and its tax, what was paid and what is still owed. */
export function driverStatement(entries: LedgerEntry[], driverId: string) {
  const mine = entries.filter((e) => e.driver_id === driverId);
  const lines: StatementLine[] = mine
    .filter((e) => e.kind === 'payout' || e.kind === 'payout_reversal' || ['captured', 'succeeded', 'pending'].includes(e.status))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((e) => ({
      day: e.day, trip_id: e.trip_id, service_type: e.service_type, kind: e.kind, payment_kind: e.payment_kind, status: e.status,
      fare_cents: e.fare_cents, fare_tax_cents: taxSum(e.fare_tax), tip_cents: e.tip_cents, platform_fee_cents: e.platform_fee_cents,
      platform_fee_tax_cents: taxSum(e.platform_fee_tax), earned_cents: e.driver_cents, paid_out_cents: e.paid_out_cents,
    }));
  const s = summarize(mine, 'month').total;
  const fareTax = mine.filter((e) => e.kind === 'charge' || e.kind === 'refund').reduce((t, e) => addTax(t, e.fare_tax), noTax());
  const feeTax = mine.filter((e) => e.kind === 'charge' || e.kind === 'refund').reduce((t, e) => addTax(t, e.platform_fee_tax), noTax());
  const remitters = new Set(mine.filter((e) => e.kind === 'charge').map((e) => e.tax_remitter));
  return {
    driver_id: driverId,
    driver_name: mine.find((e) => e.driver_name)?.driver_name ?? null,
    lines,
    totals: {
      trips: s.trips, fare_cents: s.fare_cents, tips_cents: s.tips_cents, refunds_taken_back_cents: mine.filter((e) => e.kind === 'refund').reduce((a, e) => a - e.driver_cents, 0),
      platform_fee_cents: s.platform_fee_cents, platform_fee_tax: feeTax, fare_tax: fareTax,
      earned_cents: s.driver_earned_cents, paid_out_cents: s.paid_out_cents, held_cents: s.held_cents, failed_cents: s.failed_cents,
      /** Earned in the period and not yet sent (held or failed payouts of the period, or no payout yet). */
      owed_cents: s.driver_earned_cents - s.paid_out_cents,
    },
    /** Who filed the fare tax for this driver's rides: 'driver' = the driver files it with their return. */
    tax_remitters: [...remitters],
  };
}

// ---------------------------------------------------------------------------------------------- journal

export interface Account { code: string; fr: string; en: string }
export const ACCOUNTS = {
  stripe: { code: '1010', fr: 'Solde Stripe', en: 'Stripe balance' },
  drivers: { code: '2100', fr: 'Dû aux chauffeurs', en: 'Due to drivers' },
  GST: { code: '2200', fr: 'TPS à remettre', en: 'GST payable' },
  QST: { code: '2210', fr: 'TVQ à remettre', en: 'QST payable' },
  HST: { code: '2220', fr: 'TVH à remettre', en: 'HST payable' },
  regFees: { code: '2300', fr: 'Redevance à remettre', en: 'Regulatory fees payable' },
  revenue: { code: '4000', fr: 'Revenus – frais de plateforme', en: 'Platform fee revenue' },
  absorbed: { code: '5100', fr: 'Remboursements assumés par TransPo', en: 'Refunds absorbed by TransPo' },
  promotions: { code: '5200', fr: 'Promotions (codes promo)', en: 'Promotions (promo codes)' },
} satisfies Record<string, Account>;

export interface JournalLine { day: string; ref: string; trip_id: string; account: Account; debit_cents: number; credit_cents: number; memo: string }

/**
 * Double-entry journal of the entries (TransPo collects as agent: the fare is the driver's money,
 * TransPo's revenue is its fee). Every entry balances. Held and failed payouts are still owed
 * (no line until sent). Ready to import into the accounting software.
 */
export function journal(entries: LedgerEntry[]): JournalLine[] {
  const out: JournalLine[] = [];
  for (const e of entries) {
    const lines: [Account, number][] = []; // + = credit, - = debit
    if (e.kind === 'charge' || e.kind === 'refund') {
      if (!['captured', 'succeeded', 'pending'].includes(e.status)) continue;
      // Charge: Dr Stripe / Cr drivers, revenue, fees, TransPo's taxes. Refund: the same, reversed.
      lines.push([ACCOUNTS.stripe, -e.gross_cents]);
      lines.push([ACCOUNTS.drivers, e.driver_cents]);
      lines.push([ACCOUNTS.revenue, e.platform_fee_cents]);
      lines.push([ACCOUNTS.regFees, e.reg_fees_cents]);
      for (const c of TAX_CODES) {
        const transpoTax = e.fee_tax[c] + e.platform_fee_tax[c] + (e.tax_remitter === 'driver' ? 0 : e.fare_tax[c]);
        lines.push([ACCOUNTS[c], transpoTax]);
      }
      if (e.absorbed_cents) lines.push([ACCOUNTS.absorbed, -e.absorbed_cents]);
      if (e.promo_cents) lines.push([ACCOUNTS.promotions, -e.promo_cents]);
    } else {
      if (e.kind === 'payout' && e.status !== 'sent') continue;
      lines.push([ACCOUNTS.drivers, -e.paid_out_cents]);
      lines.push([ACCOUNTS.stripe, e.paid_out_cents]);
    }
    const memo = `${e.kind}${e.payment_kind ? ` ${e.payment_kind}` : ''} ${e.service_type}`;
    for (const [account, v] of lines) {
      if (!v) continue;
      out.push({ day: e.day, ref: e.id, trip_id: e.trip_id, account, debit_cents: v < 0 ? -v : 0, credit_cents: v > 0 ? v : 0, memo });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- Stripe reconciliation

/** A Stripe balance transaction, reduced to what reconciliation needs. */
export interface StripeTxn {
  id: string;
  /** charge, payment, refund, payment_refund, transfer, transfer_refund (reversal), payout, stripe_fee, adjustment... */
  type: string;
  /** The charge / refund / transfer / payout id it is for. For a transfer reversal, the transfer reversed. */
  source_id: string | null;
  amount_cents: number;
  fee_cents: number;
  net_cents: number;
  created: string;
}

export type ReconStatus = 'ok' | 'amount_differs' | 'missing_in_stripe' | 'missing_in_transpo' | 'no_stripe_id';
export interface ReconRow { ref: string; kind: 'charge' | 'refund' | 'payout' | 'payout_reversal' | 'other'; trip_id: string | null; stripe_id: string | null; transpo_cents: number | null; stripe_cents: number | null; status: ReconStatus; day: string }

const STRIPE_KIND: Record<string, ReconRow['kind']> = { charge: 'charge', payment: 'charge', refund: 'refund', payment_refund: 'refund', transfer: 'payout', transfer_refund: 'payout_reversal' };

/**
 * Compares TransPo's records with Stripe's balance transactions for the same period. Amounts on
 * both sides are from TransPo's point of view (a payout is positive). Stripe's own fees and bank
 * payouts are totalled, and anything else on the Stripe balance (disputes, adjustments) is listed.
 * `stripe` should cover a day either side of the period, so items near midnight still match.
 */
export function reconcile(entries: LedgerEntry[], stripe: StripeTxn[], period: { from: string; to: string }, dayOf: (iso: string) => string) {
  const rows: ReconRow[] = [];
  const want = new Map<string, { kind: ReconRow['kind']; cents: number; e: LedgerEntry }>();
  for (const e of entries) {
    if (e.kind === 'charge' && e.status !== 'captured') continue;
    if (e.kind === 'refund' && e.status === 'failed') continue;
    if (e.kind === 'payout' && e.status !== 'sent') continue;
    const cents = e.kind === 'charge' || e.kind === 'refund' ? e.gross_cents : e.paid_out_cents;
    if (!e.stripe_id) { rows.push({ ref: e.id, kind: e.kind, trip_id: e.trip_id, stripe_id: null, transpo_cents: cents, stripe_cents: null, status: 'no_stripe_id', day: e.day }); continue; }
    const key = `${e.kind}:${e.stripe_id}`;
    const w = want.get(key);
    want.set(key, { kind: e.kind, cents: (w?.cents ?? 0) + cents, e });
  }
  const got = new Map<string, { cents: number; day: string }>();
  let fees = 0; let bank = 0;
  const other: StripeTxn[] = [];
  for (const t of stripe) {
    fees += t.fee_cents;
    if (t.type === 'stripe_fee') { fees -= t.amount_cents; continue; }
    if (t.type === 'payout') { if (dayOf(t.created) >= period.from && dayOf(t.created) < period.to) bank -= t.amount_cents; continue; }
    const kind = STRIPE_KIND[t.type];
    if (!kind || !t.source_id) { if (dayOf(t.created) >= period.from && dayOf(t.created) < period.to) other.push(t); continue; }
    // Payouts and reversals are money leaving / coming back to the balance: flip to TransPo's side.
    const cents = kind === 'payout' || kind === 'payout_reversal' ? -t.amount_cents : t.amount_cents;
    const key = `${kind}:${t.source_id}`;
    got.set(key, { cents: (got.get(key)?.cents ?? 0) + cents, day: dayOf(t.created) });
  }
  for (const [key, w] of want) {
    const g = got.get(key);
    rows.push({ ref: w.e.id, kind: w.kind, trip_id: w.e.trip_id, stripe_id: w.e.stripe_id, transpo_cents: w.cents, stripe_cents: g?.cents ?? null, day: w.e.day, status: !g ? 'missing_in_stripe' : g.cents === w.cents ? 'ok' : 'amount_differs' });
    got.delete(key);
  }
  for (const [key, g] of got) {
    if (g.day < period.from || g.day >= period.to) continue; // outside the period: matched by the next or previous one
    const cut = key.indexOf(':');
    const kind = key.slice(0, cut) as ReconRow['kind']; const id = key.slice(cut + 1);
    rows.push({ ref: key, kind, trip_id: null, stripe_id: id, transpo_cents: null, stripe_cents: g.cents, status: 'missing_in_transpo', day: g.day });
  }
  const order: ReconStatus[] = ['amount_differs', 'missing_in_transpo', 'missing_in_stripe', 'no_stripe_id', 'ok'];
  rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.day.localeCompare(b.day));
  const count = (s: ReconStatus) => rows.filter((r) => r.status === s).length;
  return {
    rows,
    counts: { ok: count('ok'), amount_differs: count('amount_differs'), missing_in_stripe: count('missing_in_stripe'), missing_in_transpo: count('missing_in_transpo'), no_stripe_id: count('no_stripe_id') },
    /** Stripe's processing fees in the period (TransPo's expense). */
    stripe_fees_cents: fees,
    /** Sent from the Stripe balance to TransPo's bank account. */
    bank_payouts_cents: bank,
    /** Disputes, adjustments and anything else on the balance. */
    other: other.map((t) => ({ id: t.id, type: t.type, amount_cents: t.amount_cents, fee_cents: t.fee_cents, day: dayOf(t.created) })),
  };
}

// ---------------------------------------------------------------------------------------------- CSV

/** CSV with a BOM (Excel opens the accents), CRLF lines. */
export function csv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => { const s = String(v ?? ''); return /[",\n;\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
export const dollars = (c: number) => (c / 100).toFixed(2);

export function ledgerCsv(entries: LedgerEntry[]): string {
  return csv([
    ['date', 'id', 'type', 'paiement', 'statut', 'course', 'service', 'marche', 'exploitant', 'chauffeur', 'qui_remet_taxes', 'stripe',
      'montant_carte', 'course_avant_taxes', 'redevance', 'tps', 'tvq', 'tvh', 'tps_redevance', 'tvq_redevance', 'pourboire',
      'frais_transpo', 'tps_frais_transpo', 'tvq_frais_transpo', 'tvh_frais_transpo', 'part_chauffeur', 'assume_par_transpo', 'verse_au_chauffeur', 'compte_stripe'],
    ...entries.map((e) => [e.day, e.id, e.kind, e.payment_kind, e.status, e.trip_id, e.service_type, e.market, e.operator_name ?? e.operator_code, e.driver_name, e.tax_remitter, e.stripe_id,
      dollars(e.gross_cents), dollars(e.fare_cents), dollars(e.reg_fees_cents), dollars(e.fare_tax.GST), dollars(e.fare_tax.QST), dollars(e.fare_tax.HST),
      dollars(e.fee_tax.GST), dollars(e.fee_tax.QST), dollars(e.tip_cents), dollars(e.platform_fee_cents),
      dollars(e.platform_fee_tax.GST), dollars(e.platform_fee_tax.QST), dollars(e.platform_fee_tax.HST), dollars(e.driver_cents), dollars(e.absorbed_cents), dollars(e.paid_out_cents), e.stripe_account ?? 'taxi']),
  ]);
}

export function journalCsv(lines: JournalLine[]): string {
  return csv([
    ['date', 'reference', 'course', 'compte', 'nom_du_compte', 'debit', 'credit', 'description'],
    ...lines.map((l) => [l.day, l.ref, l.trip_id, l.account.code, l.account.fr, l.debit_cents ? dollars(l.debit_cents) : '', l.credit_cents ? dollars(l.credit_cents) : '', l.memo]),
  ]);
}

export function summaryCsv(s: { rows: SummaryRow[]; total: SummaryRow }): string {
  return csv([
    ['periode', 'courses', 'facture', 'rembourse', 'ventes_nettes', 'courses_avant_taxes', 'redevance', 'tps', 'tvq', 'tvh', 'pourboires',
      'frais_transpo', 'taxes_sur_frais_transpo', 'assume_par_transpo', 'promotions', 'gagne_par_chauffeurs', 'verse', 'retenu', 'echoue', 'revenu_net_transpo'],
    ...[...s.rows, s.total].map((r) => [r.period, r.trips, ...SUM_KEYS.slice(1).map((k) => dollars(r[k] as number))]),
  ]);
}
