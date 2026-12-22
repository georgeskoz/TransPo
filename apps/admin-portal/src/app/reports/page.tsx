"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { driverNumber, errorText, type AdminTripReport, type ReportStatus } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

type Filter = "active" | "resolved" | "all";

/**
 * What riders and drivers reported about a ride (behaviour, safety, fare...), open ones first. Staff note what
 * they did and close it. The other person is never told, and nobody is blocked automatically.
 */
export default function ReportsPage() {
  const { lang, t } = useLang();
  const x = t.reports;
  const [filter, setFilter] = useState<Filter>("active");
  const [rows, setRows] = useState<AdminTripReport[]>();
  const [error, setError] = useState<string>();

  const load = useCallback(() => {
    adminClient().admin.tripReports(filter).then((r) => { setRows(r.reports); setError(undefined); }).catch((e) => setError(errorText(e, lang)));
  }, [filter, lang]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <h1>{t.nav.reports}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      <div className="tabs" role="tablist">
        {(["active", "resolved", "all"] as const).map((k) => (
          <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>{x.filters[k]}</button>
        ))}
      </div>
      {!rows && !error ? <p>{t.common.loading}</p> : null}
      {rows?.map((r) => <Report key={r.id} r={r} onSaved={load} />)}
      {rows && !rows.length ? <div className="card"><p className="sub" style={{ margin: 0 }}>{x.none}</p></div> : null}
    </>
  );
}

function Report({ r, onSaved }: { r: AdminTripReport; onSaved: () => void }) {
  const { lang, t } = useLang();
  const x = t.reports;
  const [note, setNote] = useState(r.staff_note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const when = (s: string) => new Date(s).toLocaleString(tag(lang), { dateStyle: "medium", timeStyle: "short" });
  const byRider = r.reported_by === "rider";

  async function save(status?: ReportStatus) {
    setBusy(true); setError(undefined);
    try {
      await adminClient().admin.updateTripReport(r.id, { ...(status ? { status } : {}), note: note.trim() || null });
      onSaved();
    } catch (e) { setError(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }

  const driver = r.driver_id
    ? <><Link href={`/driver?id=${r.driver_id}`}>{r.driver_name ?? "—"}{r.driver_number != null ? ` #${driverNumber(r.driver_number)}` : ""}</Link> {r.driver_phone ?? ""}</> : <>—</>;
  const rider = r.rider_id ? <><Link href={`/trips?rider=${r.rider_id}`}>{r.rider_name ?? "—"}</Link> {r.rider_phone ?? ""}</> : <>{x.streetHail}</>;
  return (
    <div className="card">
      <div className="card-head">
        <h2>
          <span className="pill" style={r.category === "safety" ? { background: "#fde2e1" } : undefined}>{x.categories[r.category] ?? r.category}</span>{" "}
          {byRider ? x.byRider : x.byDriver}
        </h2>
        <span className={`status ${r.status === "open" ? "cancelled" : r.status === "in_review" ? "requested" : "completed"}`}>{x.status[r.status]}</span>
      </div>
      <p style={{ whiteSpace: "pre-wrap" }}>{r.message ?? <span className="sub">{x.noMessage}</span>}</p>
      <dl className="kv">
        <dt>{x.sent}</dt><dd>{when(r.created_at)}</dd>
        <dt>{x.driver}</dt><dd>{driver}</dd>
        <dt>{x.rider}</dt><dd>{rider}</dd>
        <dt>{x.trip}</dt><dd><Link href={`/trips?id=${r.trip_id}`}>{r.trip_id.slice(0, 8).toUpperCase()}</Link> · {when(r.requested_at)} · {t.trips.status[r.trip_status] ?? r.trip_status}<br />
          <span className="sub">{r.pickup_address ?? "—"} → {r.dropoff_address ?? "—"}</span></dd>
        {r.handled_at ? <><dt>{x.handled}</dt><dd>{when(r.handled_at)} · {r.handled_by_name ?? "—"}</dd></> : null}
      </dl>
      <div className="field"><label htmlFor={`note-${r.id}`}>{x.note}</label>
        <textarea id={`note-${r.id}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="row" style={{ gap: 8 }}>
        {r.status === "open" ? <button className="secondary" disabled={busy} onClick={() => { void save("in_review"); }}>{x.take}</button> : null}
        {r.status !== "resolved" ? <button disabled={busy} onClick={() => { void save("resolved"); }}>{x.resolve}</button>
          : <button className="secondary" disabled={busy} onClick={() => { void save("open"); }}>{x.reopen}</button>}
        <button className="secondary" disabled={busy || note.trim() === (r.staff_note ?? "")} onClick={() => { void save(); }}>{x.saveNote}</button>
      </div>
    </div>
  );
}
