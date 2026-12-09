"use client";
import { useCallback, useEffect, useState } from "react";
import type { DriverVehicle, QuebecBillingStatus, QuebecReport, QuebecReportKind } from "@transpo/client";
import { adminClient } from "../api";

const REPORTS: { kind: QuebecReportKind; label: string; who: string; period: boolean }[] = [
  { kind: "ctq-trips", label: "Rapport trimestriel des courses (art. 51 / 35)", who: "CTQ, tous les 3 mois", period: true },
  { kind: "trip-register", label: "Registre des courses (art. 49 / 29)", who: "À conserver 3 ans", period: true },
  { kind: "adapted-requests", label: "Demandes en automobile adaptée (art. 53 / 37)", who: "Ministère des Transports, tous les 3 mois", period: true },
  { kind: "vehicles", label: "Registre des automobiles (art. 26)", who: "SAAQ, chaque jour", period: false },
  { kind: "drivers", label: "Registre des chauffeurs (art. 27)", who: "SAAQ, chaque jour", period: false },
  { kind: "driver-tax", label: "Relevés TPS/TVQ des chauffeurs", who: "Revenu Québec (entente), chaque période", period: true },
  { kind: "redevance", label: "Redevance à remettre", who: "Revenu Québec", period: true },
];

const VEHICLE_STATUS: Record<DriverVehicle["status"], string> = { pending: "À vérifier", registered: "Inscrite", struck_off: "Radiée" };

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
  const [period, setPeriod] = useState(currentQuarter());
  const [billing, setBilling] = useState<QuebecBillingStatus>();
  const [cars, setCars] = useState<Awaited<ReturnType<ReturnType<typeof adminClient>["admin"]["vehicles"]>>>();
  const [report, setReport] = useState<QuebecReport>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = useCallback(() => {
    const api = adminClient().admin;
    api.quebecBilling().then(setBilling).catch((e) => setError(String(e.message ?? e)));
    api.vehicles("pending").then(setCars).catch((e) => setError(String(e.message ?? e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function open(kind: QuebecReportKind, csv: boolean) {
    const r = REPORTS.find((x) => x.kind === kind)!;
    setBusy(kind);
    try {
      const data = await adminClient().admin.quebecReport(kind, r.period ? period : undefined);
      if (csv) download(`${kind}${r.period ? `-${period}` : ""}.csv`, toCsv(data));
      else setReport(data);
    } catch (e) {
      setNotice(`Erreur : ${String((e as Error).message ?? e)}`);
    } finally {
      setBusy(undefined);
    }
  }

  async function verify(id: string, plate: string) {
    if (!window.confirm(`Confirmer que l'automobile ${plate} est autorisée par la SAAQ (vérification mécanique, immatriculation, assurance) ?`)) return;
    setBusy(id);
    try { await adminClient().admin.verifyVehicle(id); setNotice(`${plate} est inscrite au registre.`); load(); }
    catch (e) { setNotice(`Erreur : ${String((e as Error).message ?? e)}`); }
    finally { setBusy(undefined); }
  }

  async function retry() {
    setBusy("retry");
    try { const r = await adminClient().admin.retryQuebecBilling(); setNotice(`${r.retried} transaction(s) renvoyée(s).`); load(); }
    catch (e) { setNotice(`Erreur : ${String((e as Error).message ?? e)}`); }
    finally { setBusy(undefined); }
  }

  return (
    <>
      <h1>Québec</h1>
      <p className="sub">Obligations du répartiteur (ou répondant) : automobiles et chauffeurs autorisés, rapports à la CTQ et au ministère des Transports, facturation obligatoire et relevés pour Revenu Québec.</p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <h2>Facturation obligatoire (Revenu Québec)</h2>
      <div className="card">
        {billing ? (
          <>
            {!billing.certified ? (
              <div className="banner danger">
                Aucun système d’enregistrement des ventes certifié n’est branché ({billing.recorder === "off" ? "désactivé" : "simulation"}).
                Les factures ne sont pas transmises à Revenu Québec. {billing.rides_enabled ? "Les courses au Québec restent ouvertes (développement ou projet pilote fermé)." : "Les courses au Québec sont fermées."}
              </div>
            ) : null}
            <p>Transmises : <strong>{billing.transmitted}</strong> · Simulées : {billing.simulated} · En attente : <strong>{billing.waiting}</strong>
              {billing.overdue ? <> · <span style={{ color: "#b00020" }}>En retard (plus de 48 h) : <strong>{billing.overdue}</strong></span></> : null}
              {" "}· Appareil : {billing.device_id}</p>
            {billing.waiting ? <button disabled={busy === "retry" || !billing.recorder || billing.recorder === "off"} onClick={retry}>Renvoyer maintenant</button> : null}
            {billing.waiting_list.length ? (
              <table>
                <thead><tr><th>No SEV</th><th>Type</th><th>Course</th><th>Essais</th><th>Erreur</th><th>À transmettre avant</th></tr></thead>
                <tbody>
                  {billing.waiting_list.map((t) => (
                    <tr key={t.id}>
                      <td>{t.sev_number}</td><td>{t.kind === "invoice" ? "Facture" : "Note de crédit"}</td><td>{t.trip_id.slice(0, 8)}</td>
                      <td>{t.attempts}</td><td>{t.last_error ?? "—"}</td><td>{new Date(t.transmit_by).toLocaleString("fr-CA")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </>
        ) : "Chargement…"}
      </div>

      <h2>Automobiles à vérifier</h2>
      <div className="card">
        <table>
          <thead><tr><th>Automobile</th><th>NIV</th><th>Propriétaire</th><th>Chauffeur</th><th>Motorisation</th><th>Statut</th><th></th></tr></thead>
          <tbody>
            {(cars ?? []).map(({ vehicle: v, driver_name, licence_file_number }) => (
              <tr key={v.id}>
                <td>{v.make} {v.model} {v.model_year}<br /><span className="sub">{v.plate}</span></td>
                <td>{v.vin}</td>
                <td>{v.owner_name}{v.owner_identifier ? <><br /><span className="sub">{v.owner_identifier}</span></> : null}</td>
                <td>{driver_name ?? "—"}<br /><span className="sub">{licence_file_number ?? "no de dossier manquant"}</span></td>
                <td>{v.engine_type}{v.low_emission ? " (faibles émissions)" : ""}</td>
                <td><span className="pill">{VEHICLE_STATUS[v.status]}</span></td>
                <td><button disabled={busy === v.id} onClick={() => verify(v.id, v.plate)}>Inscrire</button></td>
              </tr>
            ))}
            {cars && cars.length === 0 ? <tr><td colSpan={7}>Aucune automobile en attente.</td></tr> : null}
          </tbody>
        </table>
      </div>

      <h2>Rapports</h2>
      <div className="card">
        <label>Période{" "}
          <input value={period} onChange={(e) => setPeriod(e.target.value.trim())} placeholder="2026-Q4 ou 2026-11" style={{ width: 120 }} />
        </label>
        <table>
          <thead><tr><th>Rapport</th><th>Destinataire</th><th></th></tr></thead>
          <tbody>
            {REPORTS.map((r) => (
              <tr key={r.kind}>
                <td>{r.label}</td><td>{r.who}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button className="secondary" disabled={busy === r.kind} onClick={() => open(r.kind, false)}>Voir</button>
                  <button disabled={busy === r.kind} style={{ marginLeft: 6 }} onClick={() => open(r.kind, true)}>CSV</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="sub">Le format exact demandé par la CTQ (« modèle fourni par la Commission ») reste à confirmer avec elle ; les colonnes suivent le texte du règlement.</p>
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
                {report.rows.length === 0 ? <tr><td colSpan={report.columns.length}>Aucune ligne pour cette période.</td></tr> : null}
              </tbody>
            </table>
          </div>
          {report.rows.length > 200 ? <p className="sub">200 premières lignes sur {report.rows.length}. Téléchargez le CSV pour tout voir.</p> : null}
        </div>
      ) : null}
    </>
  );
}
