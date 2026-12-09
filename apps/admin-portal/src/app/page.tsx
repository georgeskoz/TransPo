"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { OpsCheckStatus, OpsReport } from "@transpo/client";
import { adminClient } from "./api";

const CHECK_LABEL: Record<string, string> = {
  database: "Base de données (ms)",
  migrations: "Migrations non appliquées",
  trips_stuck_in_dispatch: "Demandes sans chauffeur depuis 15 min",
  trips_running_too_long: "Trajets ouverts depuis plus de 6 h",
  quebec_sales_pending: "Transactions MEV en attente",
  payments_failed_24h: "Paiements refusés (24 h)",
  driver_transfers_failed: "Virements chauffeurs refusés",
  server_errors_15min: "Erreurs serveur (15 min)",
  "job:quebec_billing_retry": "Tâche : renvoi MEV (min)",
  "job:account_purge": "Tâche : purge des comptes (min)",
};
const DOT: Record<OpsCheckStatus, string> = { ok: "#1a7f37", warn: "#b26a00", fail: "#c62828" };
const STATUS_LABEL: Record<OpsCheckStatus, string> = { ok: "Tout va bien", warn: "À surveiller", fail: "Problème" };

function SystemHealth() {
  const [report, setReport] = useState<OpsReport>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const load = () => adminClient().admin.ops().then((r) => { setReport(r); setError(undefined); }).catch((e) => setError(String(e.message ?? e)));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  if (error) return <p className="sub">État du système indisponible : {error}</p>;
  if (!report) return <p className="sub">Vérification du système…</p>;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="big" style={{ color: DOT[report.status] }}>{STATUS_LABEL[report.status]}</div>
      <table>
        <tbody>
          {report.checks.map((c) => (
            <tr key={c.name} title={c.detail}>
              <td><span style={{ color: DOT[c.status] }}>●</span> {CHECK_LABEL[c.name] ?? c.name}</td>
              <td style={{ textAlign: "right" }}>{c.value ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub">Mis à jour {new Date(report.at).toLocaleTimeString("fr-CA")}. Passez la souris sur une ligne pour le détail.</p>
    </div>
  );
}

export default function Home() {
  return (
    <>
      <h1>Tableau de bord</h1>
      <p className="sub">Gatineau (QC) et Ottawa (ON). Taxis : prise en charge seulement du côté où le chauffeur est licencié.</p>
      <div className="grid">
        <Link href="/tariffs" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">Tarifs</div>
          <p className="sub">Taximètre CTQ et Ottawa, livraison. Simulateur avant publication.</p>
        </Link>
        <Link href="/permits" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">Permis</div>
          <p className="sub">Documents des chauffeurs à approuver. Le taxi se déverrouille quand tout est vérifié.</p>
        </Link>
      </div>
      <h2>État du système</h2>
      <SystemHealth />
    </>
  );
}
