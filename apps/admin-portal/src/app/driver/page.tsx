"use client";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { errorText, money, type AdminDriverProfile } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";
import { AccountActions } from "../people/account-actions";

/** One driver on one page: account, documents, car, trips and money over 30 days. Opened from Drivers or Riders. */
function DriverProfile() {
  const { lang, t } = useLang();
  const x = t.driver;
  const id = useSearchParams().get("id") ?? "";
  const [p, setP] = useState<AdminDriverProfile | null>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const $ = (c: number) => money(c, lang);
  const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(tag(lang)) : "—");

  const load = useCallback(() => {
    if (!id) return setP(null);
    adminClient().admin.driver(id).then(setP).catch((e) => { if ((e as { status?: number }).status === 404) setP(null); else setError(errorText(e, lang)); });
  }, [id, lang]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(status: "approved" | "suspended") {
    if (!p) return;
    const name = p.driver.full_name ?? p.driver.phone ?? "";
    if (status === "suspended" && !window.confirm(t.drivers.confirmSuspend(name))) return;
    setBusy(true);
    try {
      await adminClient().admin.setDriverStatus(p.driver.id, status);
      setNotice(status === "approved" ? t.drivers.approved(name) : t.drivers.suspended(name));
      load();
    } catch (e) {
      setNotice((e as { code?: string }).code === "documents_not_reviewed" ? t.drivers.reviewFirst(name) : t.common.error(errorText(e, lang)));
    } finally { setBusy(false); }
  }

  if (error) return <div className="banner danger">{t.common.api} : {error}</div>;
  if (p === undefined) return <p className="sub">{t.common.loading}</p>;
  if (p === null) return <><p><Link href="/drivers">← {x.back}</Link></p><div className="banner">{x.notFound}</div></>;

  const d = p.driver;
  const soon = (s: string | null) => !!s && Date.parse(s) - Date.now() < 30 * 86_400_000;
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link href="/drivers">← {x.back}</Link></p>
      <div className="page-head">
        <div>
          <h1>{d.full_name ?? d.phone ?? d.id.slice(0, 8)}</h1>
          <p className="sub">
            <span className="pill">{t.drivers.status[d.status]}</span>{" "}
            {d.disabled_at ? <span className="status cancelled">{x.accountDisabled}</span> : null}{" "}
            {t.drivers.class[d.driver_class]} · {d.active_mode === "offline" ? x.offline : x.online(x.modes[d.active_mode] ?? d.active_mode)} · {x.since(date(d.created_at))}
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {d.status !== "approved" ? <button disabled={busy} onClick={() => setStatus("approved")}>{t.common.approve}</button> : null}
          {d.status !== "suspended" ? <button disabled={busy} className="danger" onClick={() => setStatus("suspended")}>{t.common.suspend}</button> : null}
          <AccountActions person={{ id: d.user_id, name: d.full_name ?? d.phone ?? "", disabled_at: d.disabled_at }} onDone={(msg) => { setNotice(msg); load(); }} />
        </div>
      </div>
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="kpis">
        <div className="kpi"><div className="label">{x.kpi.trips}</div><div className="value">{p.stats.completed_30d}</div><div className="hint">{x.tripsHint(p.stats.completed, p.stats.cancelled_30d)}</div></div>
        <div className="kpi"><div className="label">{x.kpi.charged}</div><div className="value">{$(p.stats.charged_30d_cents)}</div></div>
        <div className="kpi"><div className="label">{x.kpi.fee}</div><div className="value">{$(p.stats.fee_30d_cents)}</div></div>
        <div className="kpi"><div className="label">{x.kpi.paid}</div><div className="value">{$(p.payouts.paid_30d_cents)}</div>
          {p.payouts.failed ? <div className="hint" style={{ color: "var(--danger)" }}>{x.failedPayouts(p.payouts.failed)}</div> : null}</div>
        <div className={`kpi${p.payouts.held_cents ? " alert" : ""}`}><div className="label">{x.kpi.held}</div><div className="value">{$(p.payouts.held_cents)}</div></div>
      </div>

      <div className="two">
        <div className="card">
          <div className="card-head"><h2>{x.documents}</h2>
            {p.documents.some((doc) => doc.status === "pending") ? <Link href="/permits">{x.reviewDocs}</Link> : null}</div>
          <table>
            <thead><tr><th>{x.docCols.document}</th><th>{x.docCols.area}</th><th>{x.docCols.status}</th><th>{x.docCols.expiry}</th><th>{x.docCols.sent}</th></tr></thead>
            <tbody>
              {p.documents.map((doc) => (
                <tr key={doc.id}>
                  <td>{doc.permit_type}{doc.review_note ? <><br /><span className="sub">{doc.review_note}</span></> : null}</td>
                  <td>{doc.jurisdiction_code}</td>
                  <td><span className={`status ${doc.status === "verified" ? "in_progress" : doc.status === "pending" ? "requested" : "cancelled"}`}>{x.docStatus[doc.status] ?? doc.status}</span></td>
                  <td>{doc.expires_at ?? "—"}{doc.status === "verified" && soon(doc.expires_at) ? <><br /><span className="sub" style={{ color: "#B45309" }}>{x.expiresSoon}</span></> : null}</td>
                  <td>{date(doc.created_at)}</td>
                </tr>
              ))}
              {p.documents.length === 0 ? <tr><td colSpan={5}>{x.noDocs}</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div>
          <div className="card">
            <div className="card-head"><h2>{x.account}</h2></div>
            <dl className="kv">
              <dt>{x.contact}</dt><dd>{d.phone ?? "—"}<br />{d.email ?? ""}</dd>
              <dt>{x.licence}</dt><dd>{d.licence_file_number ?? x.none}</dd>
              <dt>{x.gst}</dt><dd>{d.gst_hst_number ?? x.none}</dd>
              <dt>{x.qst}</dt><dd>{d.qst_number ?? x.none}</dd>
            </dl>
            <p style={{ marginBottom: 0 }}><Link href={`/trips?driver=${d.id}`}>{x.theirTrips}</Link></p>
          </div>
          <div className="card">
            <div className="card-head"><h2>{x.car}</h2></div>
            {p.vehicle ? (
              <dl className="kv">
                <dt>{x.car}</dt><dd>{p.vehicle.make} {p.vehicle.model} {p.vehicle.model_year}</dd>
                <dt>{x.plate}</dt><dd>{p.vehicle.plate}</dd>
                <dt>{x.vin}</dt><dd>{p.vehicle.vin}</dd>
                <dt>{x.owner}</dt><dd>{p.vehicle.owner_name}</dd>
                <dt>{x.docCols.status}</dt><dd>{t.quebec.vehicleStatus[p.vehicle.status]}</dd>
              </dl>
            ) : <p className="sub" style={{ margin: 0 }}>{x.noCar}</p>}
          </div>
        </div>
      </div>
    </>
  );
}

export default function DriverPage() {
  return <Suspense><DriverProfile /></Suspense>;
}
