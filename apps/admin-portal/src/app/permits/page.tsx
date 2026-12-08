"use client";
import { useCallback, useEffect, useState } from "react";
import type { PendingPermit } from "@transpo/client";
import { adminClient } from "../api";

interface Viewing { permit: PendingPermit; url?: string; contentType?: string | null; error?: string }

export default function PermitsPage() {
  const [rows, setRows] = useState<PendingPermit[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [viewing, setViewing] = useState<Viewing>();
  const [expiresAt, setExpiresAt] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => adminClient().admin.pendingPermits().then(setRows).catch((e) => setError(String(e.message ?? e))), []);
  useEffect(() => { load(); }, [load]);

  async function open(p: PendingPermit) {
    setViewing({ permit: p }); setExpiresAt(p.expires_at ?? ""); setNote("");
    if (!p.has_document) return setViewing({ permit: p, error: "Aucune photo jointe à ce document." });
    try {
      // The signed link is valid for a few minutes; re-open the document to get a new one.
      const api = adminClient().admin;
      const d = await api.permitDocument(p.id);
      setViewing({ permit: p, url: api.absoluteUrl(d.url), contentType: d.content_type });
    } catch (e) {
      setViewing({ permit: p, error: String((e as Error).message ?? e) });
    }
  }

  async function decide(p: PendingPermit, decision: "verified" | "rejected") {
    if (decision === "rejected" && !note.trim()) return setNotice("Indiquez au chauffeur la raison du refus.");
    setBusy(true);
    try {
      const r = await adminClient().admin.verifyPermit(p.id, decision, { expires_at: expiresAt || undefined, note: note.trim() || undefined });
      setNotice(r.taxi_unlocked ? `Taxi déverrouillé pour ${p.driver_name ?? p.driver_id}.` : `${p.permit_type} : ${decision === "verified" ? "approuvé" : "refusé"}.`);
      setViewing(undefined);
      load();
    } catch (e) {
      setNotice(`Erreur : ${String((e as Error).message ?? e)}`);
    } finally {
      setBusy(false);
    }
  }

  const v = viewing;
  return (
    <>
      <h1>Permis à vérifier</h1>
      <p className="sub">Ouvrez chaque document pour voir la photo envoyée par le chauffeur. Le mode taxi se déverrouille automatiquement quand tous les documents requis du territoire sont approuvés.</p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      {v ? (
        <div className="card review">
          <div className="doc">
            {v.error ? <p style={{ color: "#fff" }}>{v.error}</p>
              : !v.url ? <p style={{ color: "#fff" }}>Chargement…</p>
              : v.contentType === "application/pdf" ? <iframe src={v.url} title={v.permit.permit_type} />
              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL, not optimisable
              : <img src={v.url} alt={`${v.permit.permit_type} – ${v.permit.driver_name ?? v.permit.driver_id}`} />}
          </div>
          <div>
            <h2 style={{ margin: "0 0 4px" }}>{v.permit.permit_type}</h2>
            <p className="sub">{v.permit.driver_name ?? v.permit.driver_id} · {v.permit.jurisdiction_code}</p>
            {v.url ? <p><a href={v.url} target="_blank" rel="noreferrer">Ouvrir en plein écran</a></p> : null}
            <div className="field">
              <label htmlFor="exp">Date d’expiration sur le document</label>
              <input id="exp" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="note">Raison du refus (visible par le chauffeur)</label>
              <textarea id="note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. : photo floue, document expiré" />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button disabled={busy} onClick={() => decide(v.permit, "verified")}>Approuver</button>
              <button disabled={busy} className="danger" onClick={() => decide(v.permit, "rejected")}>Refuser</button>
              <button className="secondary" onClick={() => setViewing(undefined)}>Fermer</button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="card">
        <table>
          <thead><tr><th>Chauffeur</th><th>Territoire</th><th>Document</th><th>Expiration</th><th>Envoyé</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map((p) => (
              <tr key={p.id} className={v?.permit.id === p.id ? "selected" : undefined}>
                <td>{p.driver_name ?? p.driver_id.slice(0, 8)}</td>
                <td>{p.jurisdiction_code}</td>
                <td>{p.permit_type} {p.content_type === "application/pdf" ? <span className="pill">PDF</span> : p.has_document ? <span className="pill">photo</span> : null}</td>
                <td>{p.expires_at ?? "—"}</td>
                <td>{new Date(p.created_at).toLocaleDateString("fr-CA")}</td>
                <td><button onClick={() => open(p)}>Vérifier</button></td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={6}>Aucun document en attente.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
