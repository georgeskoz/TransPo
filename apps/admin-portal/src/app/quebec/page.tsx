"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, type QuebecBillingStatus, type QuebecReport, type QuebecReportKind } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

const REPORTS: { kind: QuebecReportKind; period: boolean }[] = [
  { kind: "ctq-trips", period: true }, { kind: "trip-register", period: true }, { kind: "adapted-requests", period: true },
  { kind: "vehicles", period: false }, { kind: "drivers", period: false }, { kind: "driver-tax", period: true }, { kind: "redevance", period: true },
];


function currentQuarter() {
  const d = new Date();
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`;
}

/** Same format as the API's CSV export: UTF-8 with BOM so Excel keeps the accents. */
function toCsv(r: QuebecReport) {
  const cell = (v: string | number) => { const s = String(v ?? ""); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return "﻿" + [r.columns, ...r.rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function QuebecPage() {
  const { lang, t } = useLang();
  const x = t.quebec;
  const err = (e: unknown) => t.common.error(errorText(e, lang));
  const [period, setPeriod] = useState(currentQuarter());
  const [billing, setBilling] = useState<QuebecBillingStatus>();
  const [cars, setCars] = useState<Awaited<ReturnType<ReturnType<typeof adminClient>["admin"]["vehicles"]>>>();
  const [report, setReport] = useState<QuebecReport>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = useCallback(() => {
    const api = adminClient().admin;
    api.quebecBilling().then(setBilling).catch((e) => setError(errorText(e, lang)));
    api.vehicles("pending").then(setCars).catch((e) => setError(errorText(e, lang)));
  }, [lang]);
  useEffect(() => { load(); }, [load]);

  async function open(kind: QuebecReportKind, csv: boolean) {
    const r = REPORTS.find((x) => x.kind === kind)!;
    setBusy(kind);
    try {
      const data = await adminClient().admin.quebecReport(kind, r.period ? period : undefined);
      if (csv) download(`${kind}${r.period ? `-${period}` : ""}.csv`, toCsv(data));
      else setReport(data);
    } catch (e) {
      setNotice(err(e));
    } finally {
      setBusy(undefined);
    }
  }

  async function verify(id: string, plate: string) {
    if (!window.confirm(x.confirmCar(plate))) return;
    setBusy(id);
    try { await adminClient().admin.verifyVehicle(id); setNotice(x.carRegistered(plate)); load(); }
    catch (e) { setNotice(err(e)); }
    finally { setBusy(undefined); }
  }

  async function retry() {
    setBusy("retry");
    try { const r = await adminClient().admin.retryQuebecBilling(); setNotice(x.retried(r.retried)); load(); }
    catch (e) { setNotice(err(e)); }
    finally { setBusy(undefined); }
  }

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <h2>{x.billing}</h2>
      <div className="card">
        {billing ? (
          <>
            {!billing.certified ? (
              <div className="banner danger">
                {x.notCertified(billing.recorder === "off" ? x.off : x.simulation)} {billing.rides_enabled ? x.ridesOpen : x.ridesClosed}
              </div>
            ) : null}
            <p>{x.transmitted} <strong>{billing.transmitted}</strong> · {x.simulated} {billing.simulated} · {x.waiting} <strong>{billing.waiting}</strong>
              {billing.overdue ? <> · <span style={{ color: "#b00020" }}>{x.overdue} <strong>{billing.overdue}</strong></span></> : null}
              {" "}· {x.device} {billing.device_id}</p>
            {billing.waiting ? <button disabled={busy === "retry" || !billing.recorder || billing.recorder === "off"} onClick={retry}>{x.retryNow}</button> : null}
            {billing.waiting_list.length ? (
              <table>
                <thead><tr><th>{x.billingCols.sev}</th><th>{x.billingCols.type}</th><th>{x.billingCols.trip}</th><th>{x.billingCols.attempts}</th><th>{x.billingCols.error}</th><th>{x.billingCols.by}</th></tr></thead>
                <tbody>
                  {billing.waiting_list.map((tx) => (
                    <tr key={tx.id}>
                      <td>{tx.sev_number}</td><td>{tx.kind === "invoice" ? x.invoice : x.creditNote}</td><td>{tx.trip_id.slice(0, 8)}</td>
                      <td>{tx.attempts}</td><td>{tx.last_error ?? "—"}</td><td>{new Date(tx.transmit_by).toLocaleString(tag(lang))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        ) : t.common.loading}
      </div>

      <h2>{x.carsTitle}</h2>
      <div className="card">
        <table>
          <thead><tr><th>{x.carCols.car}</th><th>{x.carCols.vin}</th><th>{x.carCols.owner}</th><th>{x.carCols.driver}</th><th>{x.carCols.engine}</th><th>{x.carCols.status}</th><th></th></tr></thead>
          <tbody>
            {(cars ?? []).map(({ vehicle: v, driver_name, licence_file_number }) => (
              <tr key={v.id}>
                <td>{v.make} {v.model} {v.model_year}<br /><span className="sub">{v.plate}</span></td>
                <td>{v.vin}</td>
                <td>{v.owner_name}{v.owner_identifier ? <><br /><span className="sub">{v.owner_identifier}</span></> : null}</td>
                <td>{driver_name ?? "—"}<br /><span className="sub">{licence_file_number ?? x.noFileNumber}</span></td>
                <td>{x.engine[v.engine_type] ?? v.engine_type}{v.low_emission ? x.lowEmission : ""}</td>
                <td><span className="pill">{x.vehicleStatus[v.status]}</span></td>
                <td><button disabled={busy === v.id} onClick={() => verify(v.id, v.plate)}>{x.register}</button></td>
              </tr>
            ))}
            {cars && cars.length === 0 ? <tr><td colSpan={7}>{x.noCars}</td></tr> : null}
          </tbody>
        </table>
      </div>

      <h2>{x.reportsTitle}</h2>
      <div className="card">
        <label>{x.period}{" "}
          <input value={period} onChange={(e) => setPeriod(e.target.value.trim())} placeholder={x.periodPlaceholder} style={{ width: 120 }} />
        </label>
        <table>
          <thead><tr><th>{x.reportCols.report}</th><th>{x.reportCols.to}</th><th></th></tr></thead>
          <tbody>
            {REPORTS.map((r) => (
              <tr key={r.kind}>
                <td>{x.reports[r.kind].label}</td><td>{x.reports[r.kind].who}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button className="secondary" disabled={busy === r.kind} onClick={() => open(r.kind, false)}>{x.view}</button>
                  <button disabled={busy === r.kind} style={{ marginLeft: 6 }} onClick={() => open(r.kind, true)}>{x.csv}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="sub">{x.formatNote}{x.frenchNote ? ` ${x.frenchNote}` : ""}</p>
      </div>

      {report ? (
        <div className="card">
          <h3>{report.title}{report.period ? ` · ${report.period}` : ""}</h3>
          {report.warnings.map((w, i) => <div key={i} className="banner">{w}</div>)}
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr>{report.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>
                {report.rows.slice(0, 200).map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j}>{String(v)}</td>)}</tr>)}
                {report.rows.length === 0 ? <tr><td colSpan={report.columns.length}>{x.noRows}</td></tr> : null}
              </tbody>
            </table>
          </div>
          {report.rows.length > 200 ? <p className="sub">{x.first200(report.rows.length)}</p> : null}
        </div>
      ) : null}
    </>
  );
}
