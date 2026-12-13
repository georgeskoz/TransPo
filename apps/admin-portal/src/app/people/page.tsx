"use client";
import { useState } from "react";
import Link from "next/link";
import { errorText, money, type AdminPerson } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";
import { AccountActions } from "./account-actions";
import { RatingCell } from "../ratings/rating-cell";

export default function PeoplePage() {
  const { lang, t } = useLang();
  const p_ = t.people;
  const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(tag(lang)) : "—");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<AdminPerson[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setError(undefined);
    try { setRows(await adminClient().admin.people(q.trim())); } catch (err) { setRows(undefined); setError(errorText(err, lang)); }
  }

  return (
    <>
      <h1>{t.nav.people}</h1>
      <p className="sub">{p_.intro}</p>
      <form className="card row" onSubmit={search}>
        <div style={{ flex: 1 }}>
          <label htmlFor="q">{p_.query}</label>
          <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={p_.placeholder} style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <button type="submit" disabled={q.trim().length < 2}>{t.common.search}</button>
      </form>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      {rows ? (
        <div className="card">
          <table>
            <thead><tr><th>{p_.cols.name}</th><th>{p_.cols.contact}</th><th>{p_.cols.account}</th><th>{p_.cols.trips}</th><th>{t.ratings.rating}</th><th>{p_.cols.paid}</th><th>{p_.cols.last}</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{p.full_name ?? "—"}<br /><span className="sub">{t.common.since} {date(p.created_at)}</span></td>
                  <td>{p.phone ?? "—"}<br /><span className="sub">{p.email ?? ""}</span></td>
                  <td>
                    {p.deleted_at ? <span className="pill">{p_.deleted}</span> : p.disabled_at ? <span className="pill">{p_.disabled}</span> : <span className="pill">{p_.active}</span>}
                    {p.driver_id ? <span className="pill" style={{ marginLeft: 6 }}>{p_.driver}</span> : null}
                    {p.staff_role ? <span className="pill" style={{ marginLeft: 6 }}>{p_.staff}</span> : null}
                  </td>
                  <td>{p.trips}{p.cancelled ? <span className="sub"> ({p_.cancelled(p.cancelled)})</span> : null}</td>
                  <td style={{ whiteSpace: "nowrap" }}><RatingCell r={p.rating} /></td>
                  <td>{money(p.charged_cents, lang)}</td>
                  <td>{date(p.last_trip_at)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <Link href={`/trips?rider=${p.id}`}>{p_.theirTrips}</Link>
                    {p.driver_id ? <> · <Link href={`/trips?driver=${p.driver_id}`}>{p_.asDriver}</Link> · <Link href={`/driver?id=${p.driver_id}`}>{p_.profile}</Link></> : null}
                    {!p.deleted_at ? <div style={{ marginTop: 6 }}><AccountActions person={{ id: p.id, name: p.full_name ?? p.phone ?? p.email ?? "", disabled_at: p.disabled_at }} onDone={(m) => { setNotice(m); void search(); }} /></div> : null}
                  </td>
                </tr>
              ))}
              {rows.length === 0 ? <tr><td colSpan={8}>{p_.nobody}</td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
