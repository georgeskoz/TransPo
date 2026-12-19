"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { driverNumber, errorText, type AdminDriver, type DriverAccountStatus, type TaxRemitterMode } from "@transpo/client";
import { adminClient } from "../api";
import { approveDriver } from "./approve";
import { tag, useLang } from "../i18n";
import { RatingCell } from "../ratings/rating-cell";

const FILTERS: (DriverAccountStatus | "all")[] = ["pending_review", "approved", "suspended", "all"];
type Work = "all" | "taxi" | "parcel";
const WORK: Work[] = ["all", "taxi", "parcel"];
/** Taxi drivers: accounts that may drive a taxi. Couriers: delivery accounts, and taxi drivers who delivered parcels. */
const doesWork = (d: AdminDriver, w: Work) =>
  w === "all" || (w === "taxi" ? d.driver_class === "taxi_and_delivery" : d.driver_class === "delivery_only" || (d.parcel_trips ?? 0) > 0);

export default function DriversPage() {
  const { lang, t } = useLang();
  const d_ = t.drivers;
  const STATUS_LABEL = d_.status, CLASS_LABEL = d_.class, TAX_LABEL = d_.tax;
  const [filter, setFilter] = useState<DriverAccountStatus | "all">("pending_review");
  const [rows, setRows] = useState<AdminDriver[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [q, setQ] = useState("");
  const [work, setWork] = useState<Work>("all");
  // Search by driver ID ("07" or "#07"), name or phone.
  const matches = (d: AdminDriver) => {
    const s = q.trim().toLowerCase().replace(/^#/, "");
    if (!s) return true;
    if (/^\d+$/.test(s) && d.fleet_number === Number(s)) return true;
    const digits = s.replace(/\D/g, "");
    return (d.full_name ?? "").toLowerCase().includes(s) || (digits.length >= 3 && (d.phone ?? "").includes(digits));
  };

  const load = useCallback(() => {
    setRows(undefined);
    adminClient().admin.drivers(filter === "all" ? undefined : filter).then(setRows).catch((e) => setError(errorText(e, lang)));
  }, [filter, lang]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(d: AdminDriver, status: "approved" | "suspended") {
    const name = d.full_name ?? d.phone ?? d.id.slice(0, 8);
    if (status === "suspended" && !window.confirm(d_.confirmSuspend(name))) return;
    setBusy(d.id);
    try {
      if (status === "approved") {
        const how = await approveDriver(d.id, () => window.confirm(d_.confirmTestDriver(name)));
        setNotice(how === "test" ? d_.approvedTest(name) : d_.approved(name));
      } else {
        await adminClient().admin.setDriverStatus(d.id, status);
        setNotice(d_.suspended(name));
      }
      load();
    } catch (e) {
      const err = e as { code?: string };
      setNotice(err.code === "documents_not_reviewed" ? d_.reviewFirst(name) : t.common.error(errorText(e, lang)));
    } finally {
      setBusy(undefined);
    }
  }

  async function setTax(d: AdminDriver, value: string) {
    const name = d.full_name ?? d.phone ?? d.id.slice(0, 8);
    const mode = value === "" ? null : (value as TaxRemitterMode);
    const reason = window.prompt(d_.taxPrompt(name, mode ? TAX_LABEL[mode] : d_.asMarket));
    if (reason === null) return;
    setBusy(d.id);
    try {
      await adminClient().admin.setDriverTaxRemitter(d.id, mode, reason || undefined);
      setNotice(d_.taxSaved(name, mode ? d_.quoted(TAX_LABEL[mode]) : d_.asMarket));
      load();
    } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(undefined); }
  }

  return (
    <>
      <h1>{t.nav.drivers}</h1>
      <p className="sub">{d_.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      <div style={{ display: "flex", gap: 8, marginBottom: 8 }} title={d_.workHint}>
        {WORK.map((w) => (
          <button key={w} className={w === work ? undefined : "secondary"} onClick={() => setWork(w)}>{d_.work[w]}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        {FILTERS.map((f) => (
          <button key={f} className={f === filter ? undefined : "secondary"} onClick={() => setFilter(f)}>
            {f === "all" ? d_.all : STATUS_LABEL[f]}
          </button>
        ))}
        <input aria-label={d_.search} placeholder={d_.search} value={q} onChange={(e) => setQ(e.target.value)} style={{ marginLeft: "auto", minWidth: 220 }} />
      </div>
      <div className="card">
        <table>
          <thead><tr><th>{d_.cols.number}</th><th>{d_.cols.driver}</th><th>{d_.cols.type}</th><th>{d_.cols.documents}</th><th>{d_.cols.taxi}</th><th>{d_.cols2.done}</th><th>{t.ratings.rating}</th><th>{d_.cols.status}</th><th title={d_.taxTitle}>{d_.cols.tax}</th><th>{d_.cols.joined}</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).filter((d) => doesWork(d, work) && matches(d)).map((d) => (
              <tr key={d.id}>
                <td><strong>{d.fleet_number != null ? `#${driverNumber(d.fleet_number)}` : "—"}</strong></td>
                <td><Link href={`/driver?id=${d.id}`}><strong>{d.full_name ?? "—"}</strong></Link><br /><span className="sub">{d.phone ?? d.id.slice(0, 8)}</span></td>
                <td>{CLASS_LABEL[d.driver_class]} · {d.vehicle_type}</td>
                <td>{d_.docs(d.documents_verified, d.documents_pending, d.documents_rejected)}</td>
                <td>{d.driver_class === "delivery_only" ? "—" : d.taxi_approved ? d_.unlocked : d_.no}</td>
                <td style={{ whiteSpace: "nowrap" }}>{d.taxi_trips != null ? d_.done(d.taxi_trips, d.parcel_trips ?? 0) : "—"}</td>
                <td style={{ whiteSpace: "nowrap" }}><RatingCell r={d.rating} /></td>
                <td><span className="pill">{STATUS_LABEL[d.status]}</span></td>
                <td>
                  <select aria-label={d_.cols.tax} value={d.tax_remitter ?? ""} disabled={busy === d.id} onChange={(e) => setTax(d, e.target.value)}>
                    <option value="">{d_.asMarketOption}</option>
                    {(Object.keys(TAX_LABEL) as TaxRemitterMode[]).map((k) => <option key={k} value={k}>{TAX_LABEL[k]}</option>)}
                  </select>
                </td>
                <td>{new Date(d.created_at).toLocaleDateString(tag(lang))}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {d.status !== "approved" ? <button disabled={busy === d.id} onClick={() => setStatus(d, "approved")}>{t.common.approve}</button> : null}
                  {d.status !== "suspended" ? <button disabled={busy === d.id} className="danger" style={{ marginLeft: 6 }} onClick={() => setStatus(d, "suspended")}>{t.common.suspend}</button> : null}
                </td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={11}>{d_.empty}</td></tr> : null}
            {!rows && !error ? <tr><td colSpan={11}>{t.common.loading}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
