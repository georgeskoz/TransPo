"use client";
import { useCallback, useEffect, useState } from "react";
import type { PendingPermit } from "@transpo/client";
import { adminClient } from "../api";

export default function PermitsPage() {
  const [rows, setRows] = useState<PendingPermit[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(() => adminClient().admin.pendingPermits().then(setRows).catch((e) => setError(String(e.message ?? e))), []);
  useEffect(() => { load(); }, [load]);

  async function decide(p: PendingPermit, decision: "verified" | "rejected") {
    const r = await adminClient().admin.verifyPermit(p.id, decision);
    setNotice(r.taxi_unlocked ? `Taxi déverrouillé pour ${p.driver_name ?? p.driver_id}.` : `${p.permit_type} : ${decision === "verified" ? "approuvé" : "refusé"}.`);
    load();
  }

  return (
    <>
      <h1>Permis à vérifier</h1>
      <p className="sub">Le mode taxi se déverrouille automatiquement quand tous les documents requis du territoire sont approuvés.</p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      <div className="card">
        <table>
          <thead><tr><th>Chauffeur</th><th>Territoire</th><th>Document</th><th>Expiration</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map((p) => (
              <tr key={p.id}>
                <td>{p.driver_name ?? p.driver_id.slice(0, 8)}</td>
                <td>{p.jurisdiction_code}</td>
                <td>{p.permit_type}</td>
                <td>{p.expires_at ?? "—"}</td>
                <td style={{ display: "flex", gap: 8 }}>
                  <button onClick={() => decide(p, "verified")}>Approuver</button>
                  <button className="secondary" onClick={() => decide(p, "rejected")}>Refuser</button>
                </td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={5}>Aucun document en attente.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
