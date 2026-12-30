"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorText, money, type PayoutReport } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => { const c = new Date(d); c.setDate(c.getDate() + n); return c; };
/** Monday 00:00 of the week holding d. */
function monday(d: Date) { const c = new Date(d.getFullYear(), d.getMonth(), d.getDate()); c.setDate(c.getDate() - ((c.getDay() + 6) % 7)); return c; }

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Weekly payouts: what each driver earned from in-app payments and where that money is. */
export default function PayoutsPage() {
  const { lang, t } = useLang();
  const x = t.payouts;
  const $ = (c: number) => money(c, lang);
  const [start, setStart] = useState(() => monday(new Date()));
  const [report, setReport] = useState<PayoutReport>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const from = ymd(start), to = ymd(addDays(start, 7));
  const day = (d: Date) => d.toLocaleDateString(tag(lang), { day: "numeric", month: "long" });

  const load = useCallback(async () => {
    setError(undefined);
    try { setReport(await adminClient().admin.payouts(from, to)); } catch (e) { setError(errorText(e, lang)); }
  }, [from, to, lang]);
  useEffect(() => { void load(); }, [load]);

  async function retry() {
    setBusy(true); setNotice(undefined);
    try { const r = await adminClient().admin.retryPayouts(); setNotice(x.retried(r.retried)); await load(); }
    catch (e) { setNotice(t.common.error(errorText(e, lang))); }
    finally { setBusy(false); }
  }

  function csv() {
    if (!report) return;
    const c = x.cols;
    const cell = (v: string | number) => { const s = String(v ?? ""); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const m = (n: number) => (n / 100).toFixed(2);
    const rows = [
      [c.driver, c.account, c.trips, c.earned, c.tips, c.tax, c.fee, c.sent, c.held, c.failed, c.setup],
      ...report.drivers.map((r) => [r.full_name ?? r.phone ?? r.driver_id, x.accounts[r.stripe_account ?? "taxi"] ?? "", r.trips, m(r.earned_cents), m(r.tips_cents), m(r.tax_cents), m(r.fee_cents), m(r.sent_cents), m(r.held_cents), m(r.failed_cents), r.payouts_ready ? x.ready : x.notReady]),
    ];
    download(`payouts-${from}.csv`, "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n");
  }

  const thisWeek = ymd(monday(new Date())) === from;
  // Rides and deliveries paid from two separate Stripe accounts: one row per driver and account.
  const split = (report?.accounts?.length ?? 0) > 1;
  const tot = report?.totals;
  return (
    <>
      <div className="page-head">
        <div><h1>{x.title}</h1><p className="sub">{x.intro}</p></div>
      </div>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
          <h2>{x.week(day(start), day(addDays(start, 6)))}</h2>
          <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="secondary" onClick={() => setStart(addDays(start, -7))}>{x.prev}</button>
            <button className="secondary" disabled={thisWeek} onClick={() => setStart(monday(new Date()))}>{x.thisWeek}</button>
            <button className="secondary" disabled={thisWeek} onClick={() => setStart(addDays(start, 7))}>{x.next}</button>
            <button disabled={!report?.drivers.length} onClick={csv}>{x.csv}</button>
          </span>
        </div>
        {tot ? (
          <div className="kpis" style={{ margin: "6px 0 14px" }}>
            <div className="kpi"><div className="label">{x.cols.earned}</div><div className="value">{$(tot.earned_cents)}</div><div className="hint">{tot.trips} {x.cols.trips.toLowerCase()}</div></div>
            <div className="kpi"><div className="label">{x.cols.sent}</div><div className="value">{$(tot.sent_cents)}</div></div>
            <div className="kpi"><div className="label">{x.cols.held}</div><div className="value">{$(tot.held_cents)}</div></div>
            <div className="kpi"><div className="label">{x.cols.failed}</div><div className="value" style={tot.failed_cents ? { color: "var(--danger)" } : undefined}>{$(tot.failed_cents)}</div></div>
          </div>
        ) : null}
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>{x.cols.driver}</th>{split ? <th>{x.cols.account}</th> : null}<th>{x.cols.trips}</th><th>{x.cols.earned}</th><th>{x.cols.tips}</th><th>{x.cols.tax}</th><th>{x.cols.fee}</th>
              <th>{x.cols.sent}</th><th>{x.cols.held}</th><th>{x.cols.failed}</th><th>{x.cols.setup}</th>
            </tr></thead>
            <tbody>
              {report?.drivers.map((r) => (
                <tr key={`${r.driver_id}:${r.stripe_account ?? "taxi"}`}>
                  <td><Link href={`/driver?id=${r.driver_id}`}>{r.full_name ?? r.phone ?? r.driver_id.slice(0, 8)}</Link></td>
                  {split ? <td>{x.accounts[r.stripe_account ?? "taxi"]}</td> : null}
                  <td>{r.trips}</td><td><strong>{$(r.earned_cents)}</strong></td><td>{$(r.tips_cents)}</td><td>{$(r.tax_cents)}</td><td>{$(r.fee_cents)}</td>
                  <td>{$(r.sent_cents)}</td><td>{r.held_cents ? <strong>{$(r.held_cents)}</strong> : $(0)}</td>
                  <td style={r.failed_cents ? { color: "var(--danger)", fontWeight: 700 } : undefined}>{$(r.failed_cents)}</td>
                  <td><span className={`status ${r.payouts_ready ? "in_progress" : "requested"}`}>{r.payouts_ready ? x.ready : x.notReady}</span></td>
                </tr>
              ))}
              {tot && report?.drivers.length ? (
                <tr style={{ fontWeight: 700 }}>
                  <td>{x.total}</td>{split ? <td /> : null}<td>{tot.trips}</td><td>{$(tot.earned_cents)}</td><td>{$(tot.tips_cents)}</td><td>{$(tot.tax_cents)}</td><td>{$(tot.fee_cents)}</td>
                  <td>{$(tot.sent_cents)}</td><td>{$(tot.held_cents)}</td><td>{$(tot.failed_cents)}</td><td />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {report && !report.drivers.length ? <p className="sub">{x.empty}</p> : null}
        {tot?.reversed_cents ? <p className="sub" style={{ marginTop: 12 }}>{x.reversedNote($(tot.reversed_cents))}</p> : null}
        {tot?.cash_offset_cents ? <p className="sub" style={{ marginTop: 12 }}>{x.cashNote($(tot.cash_offset_cents))}</p> : null}
      </div>

      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
          <h2>{x.failedTitle}</h2>
          <button className="secondary" disabled={busy || !report?.failed.length} onClick={retry}>{x.retry}</button>
        </div>
        <p className="sub">{x.failedIntro}</p>
        {report?.failed.length ? (
          <ul className="todo">
            {report.failed.map((f) => (
              <li key={f.id}>
                <Link href={`/trips?id=${f.trip_id}`}>
                  <i className="dot" style={{ background: "var(--danger)" }} />
                  <span style={{ flex: 1 }}>{f.full_name ?? f.driver_id.slice(0, 8)} · {x.kind[f.kind] ?? f.kind} · {new Date(f.created_at).toLocaleDateString(tag(lang), { day: "numeric", month: "short" })}</span>
                  <strong>{$(f.amount_cents)}</strong>
                </Link>
              </li>
            ))}
          </ul>
        ) : report ? <p className="sub">{x.noFailed}</p> : null}
      </div>
    </>
  );
}
