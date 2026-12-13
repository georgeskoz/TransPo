/**
 * Accounting (Comptabilité) in demo mode: ledger entries made from the sample trips, then the same
 * reports the API serves (@transpo/pricing accounting.ts). Taxes are backed out of the tax-included
 * sample fares; one driver's payouts are held, one transfer failed, and Stripe shows one small
 * difference and one unknown charge so the reconciliation has something to show.
 */
import {
  chargeEntry, driverStatement, filterEntries, journal, journalCsv, ledgerCsv, payoutEntry, quickMethodAmounts, reconcile, refundEntry, csv, dollars,
  summarize, summaryCsv, taxRemittance, noTax, type ChargeParts, type LedgerEntry, type StripeTxn, type TaxAmounts,
} from "@transpo/pricing";
import { drivers, trips, type DemoTrip } from "./data";

const r = Math.round;
function localDay(s: string) {
  const d = new Date(s);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Splits a tax-included sample fare: GST 5 % + QST 9.975 % in Quebec (with the $0.90 redevance on taxis), HST 13 % in Ottawa. */
function parts(t: DemoTrip, gross: number): ChargeParts {
  const qc = t.market === "CA-QC";
  const preTax = r(gross / (qc ? 1.14975 : 1.13));
  const reg = qc && t.service_type === "taxi" ? 90 : 0;
  const tax: TaxAmounts = qc ? { GST: r(preTax * 0.05), QST: gross - preTax - r(preTax * 0.05), HST: 0 } : { GST: 0, QST: 0, HST: gross - preTax };
  const feeTax: TaxAmounts = qc ? { GST: r(reg * 0.05), QST: r(reg * 0.09975), HST: 0 } : noTax();
  const fee = t.fee_cents;
  return {
    fare_cents: preTax - reg, reg_fees_cents: reg,
    fare_tax: { GST: tax.GST - feeTax.GST, QST: tax.QST - feeTax.QST, HST: tax.HST }, fee_tax: feeTax, tip_cents: 0,
    platform_fee_cents: fee, platform_fee_tax: qc ? { GST: r(fee * 0.05), QST: r(fee * 0.09975), HST: 0 } : { GST: 0, QST: 0, HST: r(fee * 0.13) },
  };
}

let cache: LedgerEntry[] | null = null;
function ledger(): LedgerEntry[] {
  if (cache) return cache;
  const NOT_READY = drivers[7]!.id;
  const FAILS = trips.find((t) => t.status === "completed" && t.charged_cents && t.driver_id === drivers[2]!.id)?.id;
  const out: LedgerEntry[] = [];
  for (const t of trips) {
    if (t.status !== "completed" || !t.charged_cents || !t.completed_at) continue;
    const d = drivers.find((x) => x.id === t.driver_id);
    const base = { trip_id: t.id, service_type: t.service_type, market: t.market, operator_code: t.market === "CA-QC" ? "PROTAXI" : null, driver_id: t.driver_id, driver_name: d?.full_name ?? null, tax_remitter: "driver" as const, stripe_account: t.service_type };
    const at = t.completed_at, day = localDay(at);
    const p = parts(t, t.charged_cents);
    const fare = chargeEntry(base, { id: `pay-${t.id}`, at, day, payment_kind: "fare", status: "captured", stripe_id: `ch_demo_${t.id.slice(0, 8)}`, parts: p });
    out.push(fare);
    const ready = t.driver_id !== NOT_READY;
    out.push(payoutEntry(base, { id: `tr-${t.id}`, at, day, status: t.id === FAILS ? "failed" : ready ? "sent" : "held", stripe_id: ready ? `tr_demo_${t.id.slice(0, 8)}` : null, amount_cents: fare.driver_cents, payment_kind: "fare" }));
    if (t.tip_cents) {
      const tipAt = new Date(Date.parse(at) + 120_000).toISOString();
      const tip = chargeEntry(base, { id: `tip-${t.id}`, at: tipAt, day: localDay(tipAt), payment_kind: "tip", status: "captured", stripe_id: `ch_demo_tip_${t.id.slice(0, 8)}`, parts: { ...p, fare_cents: 0, reg_fees_cents: 0, fare_tax: noTax(), fee_tax: noTax(), tip_cents: t.tip_cents, platform_fee_cents: 0, platform_fee_tax: noTax() } });
      out.push(tip, payoutEntry(base, { id: `trtip-${t.id}`, at: tipAt, day: localDay(tipAt), status: ready ? "sent" : "held", stripe_id: ready ? `tr_demo_tip_${t.id.slice(0, 8)}` : null, amount_cents: t.tip_cents, payment_kind: "tip" }));
    }
    if (t.refunded_cents) {
      const refAt = new Date(Date.parse(at) + 20 * 3600_000).toISOString();
      // TransPo absorbs the refund (nothing taken back from the driver).
      out.push(refundEntry(base, { id: `ref-${t.id}`, at: refAt, day: localDay(refAt), payment_kind: "fare", status: "succeeded", stripe_id: `re_demo_${t.id.slice(0, 8)}`, amount_cents: t.refunded_cents, reversal_cents: 0, charge: p }));
    }
  }
  cache = out.sort((a, b) => a.at.localeCompare(b.at));
  return cache;
}

function stripeTxns(entries: LedgerEntry[]): StripeTxn[] {
  const out: StripeTxn[] = [];
  let firstTip = true;
  for (const e of entries) {
    if (!e.stripe_id || (e.kind === "payout" && e.status !== "sent")) continue;
    if (e.kind === "charge") {
      // One tip shows a cent less at Stripe: a difference to look into.
      const amount = e.payment_kind === "tip" && firstTip ? e.gross_cents - 1 : e.gross_cents;
      if (e.payment_kind === "tip") firstTip = false;
      out.push({ id: `txn_${e.id}`, type: "charge", source_id: e.stripe_id, amount_cents: amount, fee_cents: r(amount * 0.029) + 30, net_cents: amount - r(amount * 0.029) - 30, created: e.at });
    } else if (e.kind === "refund") out.push({ id: `txn_${e.id}`, type: "refund", source_id: e.stripe_id, amount_cents: e.gross_cents, fee_cents: 0, net_cents: e.gross_cents, created: e.at });
    else if (e.kind === "payout") out.push({ id: `txn_${e.id}`, type: "transfer", source_id: e.stripe_id, amount_cents: -e.paid_out_cents, fee_cents: 0, net_cents: -e.paid_out_cents, created: e.at });
  }
  const last = entries[entries.length - 1]?.at ?? new Date().toISOString();
  out.push({ id: "txn_demo_unknown", type: "charge", source_id: "ch_demo_unknown", amount_cents: 2500, fee_cents: 103, net_cents: 2397, created: last });
  // Weekly payouts from the Stripe balance to TransPo's bank.
  for (let w = 0; w < 4; w++) {
    const at = new Date(Date.now() - w * 7 * 86_400_000); at.setHours(9, 0, 0, 0);
    out.push({ id: `po_demo_${w}`, type: "payout", source_id: `po_demo_${w}`, amount_cents: -(42_000 + w * 3_150), fee_cents: 0, net_cents: -(42_000 + w * 3_150), created: at.toISOString() });
  }
  return out;
}

const csvResponse = (name: string, text: string) => new Response(text, { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** /v1/admin/accounting/... in demo mode, or null if the path isn't one of them. */
export function accountingRoute(p: string, q: URLSearchParams): Response | null {
  if (!p.startsWith("/v1/admin/accounting/")) return null;
  const from = q.get("from") ?? "", to = q.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to <= from) {
    return new Response(JSON.stringify({ error: "invalid_period" }), { status: 400, headers: { "content-type": "application/json" } });
  }
  const isCsv = q.get("format") === "csv";
  const list = filterEntries(ledger(), { from, to, market: q.get("market"), driver_id: q.get("driver"), service_type: (q.get("service") as "taxi" | "parcel" | null) || null });
  const what = p.slice("/v1/admin/accounting/".length);
  if (what === "summary") {
    const group = q.get("group") === "month" ? "month" : "day";
    const s = summarize(list, group);
    return isCsv ? csvResponse(`sommaire-${from}.csv`, summaryCsv(s)) : json({ from, to, group, ...s, markets: ["CA-ON-OTTAWA", "CA-QC"] });
  }
  if (what === "ledger") return isCsv ? csvResponse(`grand-livre-${from}.csv`, ledgerCsv(list)) : json({ from, to, entries: list.slice(-2000).reverse(), count: list.length });
  if (what === "journal") {
    const lines = journal(list);
    return isCsv ? csvResponse(`journal-${from}.csv`, journalCsv(lines)) : json({ from, to, lines });
  }
  if (what === "tax") {
    const t = taxRemittance(list);
    return isCsv ? csvResponse(`tps-tvq-${from}.csv`, csv([["ligne", "tps", "tvq", "tvh"], ...t.lines.map((l) => [l.code, dollars(l.amounts.GST), dollars(l.amounts.QST), dollars(l.amounts.HST)])])) : json({ from, to, ...t });
  }
  if (what === "drivers") {
    const ids = [...new Set(list.map((e) => e.driver_id).filter((x): x is string => !!x))];
    const rows = ids.map((id) => { const s = driverStatement(list, id); return { driver_id: id, driver_name: s.driver_name, ...s.totals }; }).sort((a, b) => b.earned_cents - a.earned_cents);
    return isCsv ? csvResponse(`chauffeurs-${from}.csv`, csv([["chauffeur", "courses", "gagne", "verse", "du"], ...rows.map((x) => [x.driver_name, x.trips, dollars(x.earned_cents), dollars(x.paid_out_cents), dollars(x.owed_cents)])])) : json({ from, to, drivers: rows });
  }
  const m = /^drivers\/([^/]+)\/statement$/.exec(what);
  if (m) {
    const d = drivers.find((x) => x.id === m[1]);
    const s = driverStatement(list, m[1]!);
    const sales = s.totals.fare_cents + s.totals.fare_tax.GST + s.totals.fare_tax.QST;
    if (isCsv) return csvResponse(`releve-${from}.csv`, csv([["date", "course", "type", "gagne", "verse"], ...s.lines.map((l) => [l.day, l.trip_id, l.kind, dollars(l.earned_cents), dollars(l.paid_out_cents)])]));
    return json({
      from, to, ...s, quick_method: s.totals.fare_tax.QST ? quickMethodAmounts(sales) : null,
      driver: { id: m[1], full_name: d?.full_name ?? null, phone: d?.phone ?? null, email: null, gst_hst_number: d ? `7${d.id.slice(-8)}RT0001` : null, qst_number: d && d !== drivers[4] ? `1${d.id.slice(-9)}TQ0001` : null },
    });
  }
  if (what === "stripe") {
    // The demo has two Stripe accounts: taxi rides and parcel deliveries, each reconciled on its own.
    const account = q.get("account") === "parcel" ? "parcel" : "taxi";
    const mine = ledger().filter((e) => (e.stripe_account ?? "taxi") === account);
    const all = filterEntries(mine, { from, to });
    const res = reconcile(all, stripeTxns(mine), { from, to }, localDay);
    return isCsv ? csvResponse(`stripe-${from}.csv`, csv([["date", "statut", "reference", "transpo", "stripe"], ...res.rows.map((x) => [x.day, x.status, x.ref, x.transpo_cents == null ? "" : dollars(x.transpo_cents), x.stripe_cents == null ? "" : dollars(x.stripe_cents)])])) : json({ from, to, provider: "demo", account, accounts: DEMO_STRIPE_ACCOUNTS.map(({ key, services, provider, label }) => ({ key, services, provider, label })), ...res });
  }
  return null;
}

/** Demo: two Stripe accounts, one for taxi rides and one for parcel deliveries. */
export const DEMO_STRIPE_ACCOUNTS = [
  { key: "taxi" as const, services: ["taxi" as const], provider: "fake" as const, label: "Compte taxi (démo)", mode: "fake" as const, publishable_key_set: true, stripe_account_id: "acct_demo_taxi", stripe_name: "Démo taxi", stripe_email: null, webhook_secret_set: true, connect_webhook_secret_set: true, error: null },
  { key: "parcel" as const, services: ["parcel" as const], provider: "fake" as const, label: "Compte livraisons (démo)", mode: "fake" as const, publishable_key_set: true, stripe_account_id: "acct_demo_parcel", stripe_name: "Démo livraisons", stripe_email: null, webhook_secret_set: true, connect_webhook_secret_set: false, error: null },
];
