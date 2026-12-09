"use client";
import { useState } from "react";
import Link from "next/link";
import { money, type AdminPerson } from "@transpo/client";
import { adminClient } from "../api";

const date = (s: string | null) => (s ? new Date(s).toLocaleDateString("fr-CA") : "—");

export default function PeoplePage() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<AdminPerson[]>();
  const [error, setError] = useState<string>();

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setError(undefined);
    try { setRows(await adminClient().admin.people(q.trim())); } catch (err) { setRows(undefined); setError(String((err as Error).message ?? err)); }
  }

  return (
    <>
      <h1>Clients</h1>
      <p className="sub">Retrouvez un client par téléphone (tel que dicté), courriel ou nom, puis ouvrez ses courses.</p>
      <form className="card row" onSubmit={search}>
        <div style={{ flex: 1 }}>
          <label htmlFor="q">Téléphone, courriel ou nom</label>
          <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex. : 819 555-0101" style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <button type="submit" disabled={q.trim().length < 2}>Chercher</button>
      </form>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {rows ? (
        <div className="card">
          <table>
            <thead><tr><th>Nom</th><th>Contact</th><th>Compte</th><th>Courses</th><th>Payé</th><th>Dernière course</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{p.full_name ?? "—"}<br /><span className="sub">depuis {date(p.created_at)}</span></td>
                  <td>{p.phone ?? "—"}<br /><span className="sub">{p.email ?? ""}</span></td>
                  <td>
                    {p.deleted_at ? <span className="pill">Supprimé</span> : p.disabled_at ? <span className="pill">Désactivé</span> : <span className="pill">Actif</span>}
                    {p.driver_id ? <span className="pill" style={{ marginLeft: 6 }}>Chauffeur</span> : null}
                    {p.staff_role ? <span className="pill" style={{ marginLeft: 6 }}>Employé</span> : null}
                  </td>
                  <td>{p.trips}{p.cancelled ? <span className="sub"> ({p.cancelled} annulée{p.cancelled > 1 ? "s" : ""})</span> : null}</td>
                  <td>{money(p.charged_cents, "fr")}</td>
                  <td>{date(p.last_trip_at)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <Link href={`/trips?rider=${p.id}`}>Ses courses</Link>
                    {p.driver_id ? <> · <Link href={`/trips?driver=${p.driver_id}`}>Comme chauffeur</Link></> : null}
                  </td>
                </tr>
              ))}
              {rows.length === 0 ? <tr><td colSpan={7}>Personne trouvée.</td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
