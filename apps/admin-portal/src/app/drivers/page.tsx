"use client";
import { useCallback, useEffect, useState } from "react";
import type { AdminDriver, DriverAccountStatus, TaxRemitterMode } from "@transpo/client";
import { adminClient } from "../api";

const STATUS_LABEL: Record<DriverAccountStatus, string> = {
  pending_review: "En attente",
  approved: "Approuvé",
  suspended: "Suspendu",
};
const CLASS_LABEL = { taxi_and_delivery: "Taxi + livraison", delivery_only: "Livraison" } as const;
const TAX_LABEL: Record<TaxRemitterMode, string> = { driver: "Le chauffeur remet", agent: "TransPo remet pour lui", platform: "TransPo fournisseur" };
const FILTERS: (DriverAccountStatus | "all")[] = ["pending_review", "approved", "suspended", "all"];

export default function DriversPage() {
  const [filter, setFilter] = useState<DriverAccountStatus | "all">("pending_review");
  const [rows, setRows] = useState<AdminDriver[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = useCallback(() => {
    setRows(undefined);
    adminClient().admin.drivers(filter === "all" ? undefined : filter).then(setRows).catch((e) => setError(String(e.message ?? e)));
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(d: AdminDriver, status: "approved" | "suspended") {
    const name = d.full_name ?? d.phone ?? d.id.slice(0, 8);
    if (status === "suspended" && !window.confirm(`Suspendre ${name} ? Le chauffeur passe hors ligne immédiatement.`)) return;
    setBusy(d.id);
    try {
      await adminClient().admin.setDriverStatus(d.id, status);
      setNotice(status === "approved" ? `${name} est approuvé et peut se mettre en ligne.` : `${name} est suspendu.`);
      load();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setNotice(err.code === "documents_not_reviewed"
        ? `${name} : vérifiez d’abord tous ses documents (au moins un approuvé, aucun en attente).`
        : `Erreur : ${String(err.message ?? e)}`);
    } finally {
      setBusy(undefined);
    }
  }

  async function setTax(d: AdminDriver, value: string) {
    const name = d.full_name ?? d.phone ?? d.id.slice(0, 8);
    const mode = value === "" ? null : (value as TaxRemitterMode);
    const reason = window.prompt(`TPS/TVQ de ${name} : ${mode ? TAX_LABEL[mode] : "comme le marché"}. Raison du changement (gardée dans l’historique) :`);
    if (reason === null) return;
    setBusy(d.id);
    try {
      await adminClient().admin.setDriverTaxRemitter(d.id, mode, reason || undefined);
      setNotice(`${name} : TPS/TVQ ${mode ? `« ${TAX_LABEL[mode]} »` : "comme le marché"} pour ses prochaines courses.`);
      load();
    } catch (e) { setNotice(`Erreur : ${String((e as Error).message ?? e)}`); } finally { setBusy(undefined); }
  }

  return (
    <>
      <h1>Chauffeurs</h1>
      <p className="sub">Un nouveau compte chauffeur reste « en attente » et ne peut pas se mettre en ligne tant qu’il n’est pas approuvé ici. Vérifiez d’abord ses documents dans « Permis à vérifier ». Le mode taxi se déverrouille séparément, quand tous les documents taxi sont approuvés.</p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        {FILTERS.map((f) => (
          <button key={f} className={f === filter ? undefined : "secondary"} onClick={() => setFilter(f)}>
            {f === "all" ? "Tous" : STATUS_LABEL[f]}
          </button>
        ))}
      </div>
      <div className="card">
        <table>
          <thead><tr><th>Chauffeur</th><th>Type</th><th>Documents</th><th>Taxi</th><th>Statut</th><th title="Qui remet la TPS/TVQ des courses de ce chauffeur. Par défaut : le réglage du marché (Paramètres).">TPS/TVQ</th><th>Inscrit</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map((d) => (
              <tr key={d.id}>
                <td>{d.full_name ?? "—"}<br /><span className="sub">{d.phone ?? d.id.slice(0, 8)}</span></td>
                <td>{CLASS_LABEL[d.driver_class]} · {d.vehicle_type}</td>
                <td>{d.documents_verified} approuvé(s){d.documents_pending ? `, ${d.documents_pending} en attente` : ""}{d.documents_rejected ? `, ${d.documents_rejected} refusé(s)` : ""}</td>
                <td>{d.driver_class === "delivery_only" ? "—" : d.taxi_approved ? "Déverrouillé" : "Non"}</td>
                <td><span className="pill">{STATUS_LABEL[d.status]}</span></td>
                <td>
                  <select aria-label="TPS/TVQ" value={d.tax_remitter ?? ""} disabled={busy === d.id} onChange={(e) => setTax(d, e.target.value)}>
                    <option value="">Comme le marché</option>
                    {(Object.keys(TAX_LABEL) as TaxRemitterMode[]).map((k) => <option key={k} value={k}>{TAX_LABEL[k]}</option>)}
                  </select>
                </td>
                <td>{new Date(d.created_at).toLocaleDateString("fr-CA")}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {d.status !== "approved" ? <button disabled={busy === d.id} onClick={() => setStatus(d, "approved")}>Approuver</button> : null}
                  {d.status !== "suspended" ? <button disabled={busy === d.id} className="danger" style={{ marginLeft: 6 }} onClick={() => setStatus(d, "suspended")}>Suspendre</button> : null}
                </td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={8}>Aucun chauffeur.</td></tr> : null}
            {!rows && !error ? <tr><td colSpan={8}>Chargement…</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
