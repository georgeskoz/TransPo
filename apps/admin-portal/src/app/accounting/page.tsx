"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  errorText, money, type AccountingCsvKind, type AccountingDrivers, type AccountingLedger, type AccountingQuery, type AccountingStatement,
  type AccountingStripe, type AccountingSummary, type AccountingTax,
} from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

type Tab = "summary" | "tax" | "drivers" | "ledger" | "stripe";
const TABS: Tab[] = ["summary", "tax", "drivers", "ledger", "stripe"];
const MARKETS = ["CA-QC", "CA-ON-OTTAWA"];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s: string, n: number) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
/** [from, to] inclusive, as shown in the date pickers. */
function preset(name: string): [string, string] {
  const now = new Date(); const y = now.getFullYear(); const m = now.getMonth();
  if (name === "lastMonth") return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
  if (name === "thisQuarter") { const q = Math.floor(m / 3) * 3; return [ymd(new Date(y, q, 1)), ymd(new Date(y, q + 3, 0))]; }
  if (name === "thisYear") return [`${y}-01-01`, `${y}-12-31`];
  return [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 0))];
}

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function AccountingPage() {
  return <Suspense><Accounting /></Suspense>;
}

/** Comptabilité: summaries, GST/QST, driver statements, ledger and Stripe reconciliation for a period. */
function Accounting() {
  const { lang, t } = useLang();
  const x = t.accounting;
  const $ = (c: number) => money(c, lang);
  const router = useRouter();
  const sp = useSearchParams();
  const tab = (TABS.includes(sp.get("tab") as Tab) ? sp.get("tab") : "summary") as Tab;
  const driver = sp.get("driver") ?? undefined;
  const [range, setRange] = useState<[string, string]>(() => preset("thisMonth"));
  const [market, setMarket] = useState("CA-QC");
  const [service, setService] = useState<"" | "taxi" | "parcel">("");
  const [group, setGroup] = useState<"day" | "month">("day");
  // Stripe tab: which Stripe account to reconcile (rides and deliveries may have separate accounts).
  const [account, setAccount] = useState<"taxi" | "parcel">("taxi");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<{ summary?: AccountingSummary; tax?: AccountingTax; drivers?: AccountingDrivers; statement?: AccountingStatement; ledger?: AccountingLedger; stripe?: AccountingStripe }>({});

  const q: AccountingQuery = useMemo(() => ({
    from: range[0], to: addDays(range[1], 1), market: market || undefined, service: service || undefined, group, driver,
    account: tab === "stripe" ? account : undefined,
  }), [range, market, service, group, driver, tab, account]);

  const go = (next: { tab?: Tab; driver?: string | null }) => {
    const p = new URLSearchParams(sp.toString());
    if (next.tab) p.set("tab", next.tab);
    if (next.driver === null) p.delete("driver"); else if (next.driver) p.set("driver", next.driver);
    router.push(`/accounting?${p}`);
  };

  const load = useCallback(async () => {
    setError(undefined); setBusy(true);
    const api = adminClient().admin.accounting;
    try {
      if (tab === "summary") setData((d) => ({ ...d, summary: undefined }));
      if (tab === "summary") { const summary = await api.summary(q); setData((d) => ({ ...d, summary })); }
      if (tab === "tax") { const tax = await api.tax(q); setData((d) => ({ ...d, tax })); }
      if (tab === "drivers" && !driver) { const drivers = await api.drivers(q); setData((d) => ({ ...d, drivers })); }
      if (tab === "drivers" && driver) { const statement = await api.statement(driver, q); setData((d) => ({ ...d, statement })); }
      if (tab === "ledger") { const ledger = await api.ledger(q); setData((d) => ({ ...d, ledger })); }
      if (tab === "stripe") { setData((d) => ({ ...d, stripe: undefined })); const stripe = await api.stripe(q); setData((d) => ({ ...d, stripe })); }
    } catch (e) { setError(errorText(e, lang)); } finally { setBusy(false); }
  }, [tab, q, driver, lang]);
  useEffect(() => { void load(); }, [load]);

  async function exportCsv(kind: AccountingCsvKind | "statement") {
    try {
      const text = await adminClient().admin.accounting.csv(kind, q);
      download(`${kind}-${q.from}-${range[1]}.csv`, text);
    } catch (e) { setError(errorText(e, lang)); }
  }
  const day = (s: string) => new Date(`${s.length === 7 ? `${s}-01` : s}T12:00:00`).toLocaleDateString(tag(lang), s.length === 7 ? { month: "long", year: "numeric" } : { day: "numeric", month: "short" });
  const csvKind: AccountingCsvKind | "statement" = tab === "drivers" && driver ? "statement" : tab;

  return (
    <>
      <div className="page-head no-print">
        <div><h1>{x.title}</h1><p className="sub">{x.intro}</p></div>
      </div>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}

      <div className="card no-print">
        <div className="row" style={{ alignItems: "end" }}>
          <label>{x.from}<input type="date" value={range[0]} onChange={(e) => e.target.value && setRange([e.target.value, range[1] < e.target.value ? e.target.value : range[1]])} /></label>
          <label>{x.to}<input type="date" value={range[1]} onChange={(e) => e.target.value && setRange([range[0] > e.target.value ? e.target.value : range[0], e.target.value])} /></label>
          <label>{x.market}<select value={market} onChange={(e) => setMarket(e.target.value)}>
            <option value="">{x.allMarkets}</option>
            {MARKETS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select></label>
          <label>{x.service}<select value={service} onChange={(e) => setService(e.target.value as "" | "taxi" | "parcel")}>
            <option value="">{x.allServices}</option><option value="taxi">{t.common.taxi}</option><option value="parcel">{t.common.parcel}</option>
          </select></label>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {Object.entries(x.presets).map(([k, label]) => <button key={k} className="secondary" onClick={() => setRange(preset(k))}>{label}</button>)}
          </span>
        </div>
        <div className="tabs" role="tablist" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 14 }}>
          {TABS.map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? undefined : "secondary"} onClick={() => go({ tab: k, driver: null })}>{x.tabs[k]}</button>
          ))}
          <span style={{ flex: 1 }} />
          {tab === "ledger" ? <button className="secondary" onClick={() => exportCsv("journal")}>{x.journalCsv}</button> : null}
          {tab === "drivers" && driver ? <button className="secondary" onClick={() => window.print()}>{x.print}</button> : null}
          <button onClick={() => exportCsv(csvKind)} disabled={busy}>{x.csv}</button>
        </div>
      </div>

      {tab === "summary" ? <Summary data={data.summary} group={group} setGroup={setGroup} fmt={$} day={day} /> : null}
      {tab === "tax" ? <Tax data={data.tax} fmt={$} /> : null}
      {tab === "drivers" && !driver ? <Drivers data={data.drivers} fmt={$} open={(id) => go({ driver: id })} /> : null}
      {tab === "drivers" && driver ? <Statement data={data.statement} fmt={$} day={day} range={range} back={() => go({ driver: null })} /> : null}
      {tab === "ledger" ? <Ledger data={data.ledger} fmt={$} day={day} /> : null}
      {tab === "stripe" ? <Stripe data={data.stripe} fmt={$} day={day} account={account} setAccount={setAccount} /> : null}
    </>
  );
}

type Fmt = (c: number) => string;

function Summary({ data, group, setGroup, fmt, day }: { data?: AccountingSummary; group: "day" | "month"; setGroup: (g: "day" | "month") => void; fmt: Fmt; day: (s: string) => string }) {
  const { t } = useLang();
  const x = t.accounting, c = x.cols;
  const tot = data?.total;
  const taxes = tot ? tot.gst_cents + tot.qst_cents + tot.hst_cents : 0;
  return (
    <>
      {tot ? (
        <div className="kpis">
          <div className="kpi dark"><div className="label">{x.kpi.sales}</div><div className="value">{fmt(tot.net_sales_cents)}</div><div className="hint">{x.kpi.salesHint(fmt(tot.charged_cents), fmt(tot.refunded_cents))}</div></div>
          <div className="kpi"><div className="label">{x.kpi.fee}</div><div className="value">{fmt(tot.transpo_net_cents)}</div><div className="hint">{x.kpi.feeHint}</div></div>
          <div className="kpi"><div className="label">{x.kpi.taxes}</div><div className="value">{fmt(taxes)}</div><div className="hint">{x.kpi.taxesHint}</div></div>
          <div className="kpi"><div className="label">{x.kpi.paid}</div><div className="value">{fmt(tot.paid_out_cents)}</div><div className="hint">{x.kpi.paidHint(fmt(tot.held_cents + tot.failed_cents))}</div></div>
        </div>
      ) : null}
      <div className="card">
        <div className="card-head">
          <h2>{x.tabs.summary}</h2>
          <span style={{ display: "flex", gap: 6 }}>
            <button className={group === "day" ? undefined : "secondary"} onClick={() => setGroup("day")}>{x.day}</button>
            <button className={group === "month" ? undefined : "secondary"} onClick={() => setGroup("month")}>{x.month}</button>
          </span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>{c.period}</th><th>{c.trips}</th><th>{c.charged}</th><th>{c.refunded}</th><th>{c.fare}</th><th>{c.regFees}</th><th>{c.gst}</th><th>{c.qst}</th><th>{c.hst}</th>
              <th>{c.tips}</th><th>{c.fee}</th><th>{c.feeTax}</th><th>{c.absorbed}</th><th>{c.earned}</th><th>{c.paid}</th><th>{c.held}</th><th>{c.net}</th>
            </tr></thead>
            <tbody>
              {[...(data?.rows ?? []), ...(tot && data?.rows.length ? [tot] : [])].map((r) => (
                <tr key={r.period} style={r.period === "total" ? { fontWeight: 700 } : undefined}>
                  <td style={{ whiteSpace: "nowrap" }}>{r.period === "total" ? c.total : day(r.period)}</td><td>{r.trips}</td><td>{fmt(r.charged_cents)}</td><td>{fmt(r.refunded_cents)}</td><td>{fmt(r.fare_cents)}</td>
                  <td>{fmt(r.reg_fees_cents)}</td><td>{fmt(r.gst_cents)}</td><td>{fmt(r.qst_cents)}</td><td>{fmt(r.hst_cents)}</td><td>{fmt(r.tips_cents)}</td>
                  <td>{fmt(r.platform_fee_cents)}</td><td>{fmt(r.platform_fee_tax_cents)}</td><td>{fmt(r.absorbed_cents)}</td><td>{fmt(r.driver_earned_cents)}</td>
                  <td>{fmt(r.paid_out_cents)}</td><td>{fmt(r.held_cents + r.failed_cents)}</td><td><strong>{fmt(r.transpo_net_cents)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && !data.rows.length ? <p className="sub">{x.empty}</p> : null}
      </div>
    </>
  );
}

function Tax({ data, fmt }: { data?: AccountingTax; fmt: Fmt }) {
  const { t } = useLang();
  const x = t.accounting, c = x.cols;
  return (
    <>
      {data ? (
        <div className="kpis">
          <div className="kpi dark"><div className="label">{x.tax.toRemit} · {c.gst}</div><div className="value">{fmt(data.transpo_total.GST)}</div></div>
          <div className="kpi dark"><div className="label">{x.tax.toRemit} · {c.qst}</div><div className="value">{fmt(data.transpo_total.QST)}</div></div>
          {data.transpo_total.HST ? <div className="kpi"><div className="label">{x.tax.toRemit} · {c.hst}</div><div className="value">{fmt(data.transpo_total.HST)}</div></div> : null}
          <div className="kpi"><div className="label">{x.tax.byDrivers}</div><div className="value">{fmt(data.drivers_total.GST + data.drivers_total.QST + data.drivers_total.HST)}</div></div>
        </div>
      ) : null}
      <div className="card">
        <p className="sub">{x.tax.intro}</p>
        <div className="table-wrap">
          <table>
            <thead><tr><th /><th>{x.tax.who}</th><th>{c.trips}</th><th>{x.tax.base}</th><th>{c.gst}</th><th>{c.qst}</th><th>{c.hst}</th></tr></thead>
            <tbody>
              {data?.lines.map((l) => (
                <tr key={l.code}>
                  <td>{x.tax.lines[l.code]}</td><td>{l.transpo_remits ? x.tax.transpo : x.tax.drivers}</td><td>{l.trips}</td><td>{fmt(l.base_cents)}</td>
                  <td>{fmt(l.amounts.GST)}</td><td>{fmt(l.amounts.QST)}</td><td>{fmt(l.amounts.HST)}</td>
                </tr>
              ))}
              {data ? (
                <tr style={{ fontWeight: 700 }}><td>{x.tax.toRemit}</td><td /><td /><td /><td>{fmt(data.transpo_total.GST)}</td><td>{fmt(data.transpo_total.QST)}</td><td>{fmt(data.transpo_total.HST)}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {data?.reg_fees_cents ? <p style={{ marginTop: 12 }}><strong>{x.tax.redevance(fmt(data.reg_fees_cents))}</strong></p> : null}
        <p className="sub" style={{ marginTop: 12 }}>{x.tax.note}</p>
      </div>
    </>
  );
}

function Drivers({ data, fmt, open }: { data?: AccountingDrivers; fmt: Fmt; open: (id: string) => void }) {
  const { t } = useLang();
  const x = t.accounting, c = x.cols;
  return (
    <div className="card">
      <p className="sub">{x.drivers.intro}</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>{x.ledger.driver}</th><th>{c.trips}</th><th>{c.fare}</th><th>{c.tips}</th><th>{c.fee}</th><th>{c.feeTax}</th><th>{x.drivers.takenBack}</th><th>{c.earned}</th><th>{c.paid}</th><th>{x.drivers.owed}</th></tr></thead>
          <tbody>
            {data?.drivers.map((d) => (
              <tr key={d.driver_id}>
                <td><a href="#" onClick={(e) => { e.preventDefault(); open(d.driver_id); }}>{d.driver_name ?? d.driver_id.slice(0, 8)}</a></td>
                <td>{d.trips}</td><td>{fmt(d.fare_cents)}</td><td>{fmt(d.tips_cents)}</td><td>{fmt(d.platform_fee_cents)}</td>
                <td>{fmt(d.platform_fee_tax.GST + d.platform_fee_tax.QST + d.platform_fee_tax.HST)}</td><td>{fmt(d.refunds_taken_back_cents)}</td>
                <td><strong>{fmt(d.earned_cents)}</strong></td><td>{fmt(d.paid_out_cents)}</td>
                <td style={d.owed_cents ? { color: "var(--danger)", fontWeight: 700 } : undefined}>{fmt(d.owed_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && !data.drivers.length ? <p className="sub">{x.empty}</p> : null}
    </div>
  );
}

function Statement({ data, fmt, day, range, back }: { data?: AccountingStatement; fmt: Fmt; day: (s: string) => string; range: [string, string]; back: () => void }) {
  const { t } = useLang();
  const x = t.accounting, s = x.statement, c = x.cols;
  if (!data) return null;
  const tt = data.totals;
  const name = data.driver.full_name ?? data.driver.id.slice(0, 8);
  return (
    <div className="card statement">
      <p className="no-print"><a href="#" onClick={(e) => { e.preventDefault(); back(); }}>{x.drivers.back}</a> · <Link href={`/driver?id=${data.driver.id}`}>{name}</Link></p>
      <h2>{s.title(name)}</h2>
      <p className="sub">{s.period(day(range[0]), day(range[1]))} · {s.taxNumbers} : {c.gst} {data.driver.gst_hst_number ?? s.missing} · {c.qst} {data.driver.qst_number ?? s.missing}</p>
      {data.operators?.length ? (
        <p className="sub">{s.operators} : {data.operators.map((o) => [o.legal_name, o.address, o.gst_hst_number ? `${c.gst} ${o.gst_hst_number}` : "", o.qst_number ? `${c.qst} ${o.qst_number}` : ""].filter(Boolean).join(" · ")).join(" | ")}</p>
      ) : null}
      <div className="kpis" style={{ marginTop: 14 }}>
        <div className="kpi dark"><div className="label">{c.earned}</div><div className="value">{fmt(tt.earned_cents)}</div><div className="hint">{tt.trips} {c.trips.toLowerCase()}</div></div>
        <div className="kpi"><div className="label">{c.paid}</div><div className="value">{fmt(tt.paid_out_cents)}</div></div>
        <div className="kpi"><div className="label">{x.drivers.owed}</div><div className="value" style={tt.owed_cents ? { color: "var(--danger)" } : undefined}>{fmt(tt.owed_cents)}</div></div>
        <div className="kpi"><div className="label">{c.fee}</div><div className="value">{fmt(tt.platform_fee_cents)}</div><div className="hint">+ {fmt(tt.platform_fee_tax.GST + tt.platform_fee_tax.QST + tt.platform_fee_tax.HST)} {c.feeTax.toLowerCase()}</div></div>
      </div>
      <table style={{ marginBottom: 16 }}>
        <tbody>
          <tr><td>{s.fareTax}</td><td>{c.gst} {fmt(tt.fare_tax.GST)} · {c.qst} {fmt(tt.fare_tax.QST)}{tt.fare_tax.HST ? ` · ${c.hst} ${fmt(tt.fare_tax.HST)}` : ""}</td></tr>
          <tr><td>{s.feeTax}</td><td>{c.gst} {fmt(tt.platform_fee_tax.GST)} · {c.qst} {fmt(tt.platform_fee_tax.QST)}{tt.platform_fee_tax.HST ? ` · ${c.hst} ${fmt(tt.platform_fee_tax.HST)}` : ""}</td></tr>
          {data.quick_method ? <tr><td>{s.quick}</td><td>{c.gst} {fmt(data.quick_method.gst_cents)} · {c.qst} {fmt(data.quick_method.qst_cents)}</td></tr> : null}
          <tr><td colSpan={2} className="sub">{data.tax_remitters.includes("driver") ? s.remitDriver : s.remitTranspo}</td></tr>
        </tbody>
      </table>
      <div className="table-wrap">
        <table>
          <thead><tr><th>{s.date}</th><th>{s.trip}</th><th>{s.type}</th><th>{c.fare}</th><th>{s.fareTaxCol}</th><th>{c.tips}</th><th>{c.fee}</th><th>{c.feeTax}</th><th>{c.earned}</th><th>{c.paid}</th></tr></thead>
          <tbody>
            {data.lines.map((l, i) => (
              <tr key={i}>
                <td style={{ whiteSpace: "nowrap" }}>{day(l.day)}</td><td><Link href={`/trips?id=${l.trip_id}`}>{l.trip_id.slice(0, 8)}</Link></td>
                <td>{s.kinds[l.kind]}{l.payment_kind ? ` (${s.pk[l.payment_kind]})` : ""}{l.status === "held" || l.status === "failed" ? ` · ${x.statuses[l.status]}` : ""}</td>
                <td>{l.fare_cents ? fmt(l.fare_cents) : ""}</td><td>{l.fare_tax_cents ? fmt(l.fare_tax_cents) : ""}</td><td>{l.tip_cents ? fmt(l.tip_cents) : ""}</td>
                <td>{l.platform_fee_cents ? fmt(l.platform_fee_cents) : ""}</td><td>{l.platform_fee_tax_cents ? fmt(l.platform_fee_tax_cents) : ""}</td>
                <td>{l.earned_cents ? fmt(l.earned_cents) : ""}</td><td>{l.paid_out_cents ? fmt(l.paid_out_cents) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data.lines.length ? <p className="sub">{x.empty}</p> : null}
    </div>
  );
}

function Ledger({ data, fmt, day }: { data?: AccountingLedger; fmt: Fmt; day: (s: string) => string }) {
  const { t } = useLang();
  const x = t.accounting, c = x.cols, s = x.statement;
  return (
    <div className="card">
      {data ? <p className="sub">{x.ledger.intro(data.count)}</p> : null}
      <div className="table-wrap">
        <table>
          <thead><tr><th>{s.date}</th><th>{s.type}</th><th>{x.ledger.status}</th><th>{s.trip}</th><th>{x.ledger.driver}</th><th>{x.market}</th><th>{x.ledger.card}</th><th>{x.ledger.taxes}</th><th>{c.fee}</th><th>{x.ledger.share}</th><th>{c.paid}</th></tr></thead>
          <tbody>
            {data?.entries.map((e) => (
              <tr key={e.id}>
                <td style={{ whiteSpace: "nowrap" }}>{day(e.day)}</td><td>{s.kinds[e.kind]}{e.payment_kind ? ` (${s.pk[e.payment_kind]})` : ""}</td><td>{x.statuses[e.status] ?? e.status}</td>
                <td><Link href={`/trips?id=${e.trip_id}`}>{e.trip_id.slice(0, 8)}</Link></td><td>{e.driver_name ?? ""}</td><td>{e.market}</td>
                <td>{e.gross_cents ? fmt(e.gross_cents) : ""}</td>
                <td>{e.kind === "charge" || e.kind === "refund" ? fmt(e.fare_tax.GST + e.fare_tax.QST + e.fare_tax.HST + e.fee_tax.GST + e.fee_tax.QST + e.fee_tax.HST) : ""}</td>
                <td>{e.platform_fee_cents ? fmt(e.platform_fee_cents) : ""}</td><td>{e.driver_cents ? fmt(e.driver_cents) : ""}</td><td>{e.paid_out_cents ? fmt(e.paid_out_cents) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && !data.entries.length ? <p className="sub">{x.empty}</p> : null}
    </div>
  );
}

function Stripe({ data, fmt, day, account, setAccount }: { data?: AccountingStripe; fmt: Fmt; day: (s: string) => string; account: "taxi" | "parcel"; setAccount: (a: "taxi" | "parcel") => void }) {
  const { t } = useLang();
  const x = t.accounting, st = x.stripe, s = x.statement;
  const problems = data?.rows.filter((r) => r.status !== "ok") ?? [];
  const [showOk, setShowOk] = useState(false);
  const rows = showOk ? data?.rows ?? [] : problems;
  const accounts = data?.accounts ?? [];
  return (
    <>
      {accounts.length > 1 ? (
        <div className="card no-print">
          <div className="row" style={{ alignItems: "center", gap: 8 }}>
            <strong>{st.account}</strong>
            {accounts.map((a) => (
              <button key={a.key} className={a.key === account ? undefined : "secondary"} onClick={() => setAccount(a.key)}>
                {st.accounts[a.key]}{a.label ? ` · ${a.label}` : ""}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {data ? (
        <div className="kpis">
          <div className="kpi"><div className="label">{st.st.ok}</div><div className="value">{data.counts.ok}</div></div>
          <div className={`kpi${problems.length ? " alert" : ""}`}><div className="label">{st.st.amount_differs} / {st.st.missing_in_transpo} / {st.st.missing_in_stripe}</div><div className="value">{data.counts.amount_differs} / {data.counts.missing_in_transpo} / {data.counts.missing_in_stripe}</div></div>
          <div className="kpi"><div className="label">{st.fees}</div><div className="value">{fmt(data.stripe_fees_cents)}</div></div>
          <div className="kpi"><div className="label">{st.bank}</div><div className="value">{fmt(data.bank_payouts_cents)}</div></div>
        </div>
      ) : null}
      <div className="card">
        <p className="sub">{st.intro}</p>
        {data && !problems.length ? <div className="banner">{st.allGood}</div> : null}
        <div className="table-wrap">
          <table>
            <thead><tr><th>{s.date}</th><th>{x.ledger.status}</th><th>{s.type}</th><th>{st.ref}</th><th>{s.trip}</th><th>{st.transpo}</th><th>{st.stripeCol}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.ref}>
                  <td style={{ whiteSpace: "nowrap" }}>{day(r.day)}</td>
                  <td><span className={`status ${r.status === "ok" ? "in_progress" : "requested"}`}>{st.st[r.status]}</span></td>
                  <td>{s.kinds[r.kind] ?? r.kind}</td><td><code>{r.stripe_id ?? r.ref}</code></td>
                  <td>{r.trip_id ? <Link href={`/trips?id=${r.trip_id}`}>{r.trip_id.slice(0, 8)}</Link> : ""}</td>
                  <td>{r.transpo_cents == null ? "" : fmt(r.transpo_cents)}</td><td>{r.stripe_cents == null ? "" : fmt(r.stripe_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data?.counts.ok ? <p style={{ marginTop: 12 }}><button className="secondary" onClick={() => setShowOk(!showOk)}>{showOk ? st.hideOk : st.showOk(data.counts.ok)}</button></p> : null}
      </div>
      {data?.other.length ? (
        <div className="card">
          <h2>{st.other}</h2>
          <ul className="todo">{data.other.map((o) => <li key={o.id}><span style={{ flex: 1 }}>{day(o.day)} · {o.type} · <code>{o.id}</code></span><strong>{fmt(o.amount_cents)}</strong></li>)}</ul>
        </div>
      ) : null}
    </>
  );
}
