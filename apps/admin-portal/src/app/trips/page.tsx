"use client";
import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { money, type AdminTripDetail, type AdminTripRow, type AdminTripSearch } from "@transpo/client";
import { adminClient } from "../api";

const $ = (c: number | null | undefined) => (c == null ? "—" : money(c, "fr"));
const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("fr-CA", { dateStyle: "short", timeStyle: "short" }) : "—");
const STATUS: Record<string, string> = {
  requested: "Recherche", matched: "Chauffeur en route", arrived: "Chauffeur arrivé", in_progress: "En course",
  picked_up: "Colis récupéré", completed: "Terminée", cancelled: "Annulée", unfulfilled: "Aucun chauffeur",
};
const METER_SOURCE: Record<string, string> = {
  device: "taximètre du téléphone, confirmé par le tracé GPS", device_adjusted: "taximètre réduit à ce que le tracé GPS confirme",
  device_unverified: "taximètre du téléphone, sans tracé GPS", trail: "tracé GPS (pas de lecture du téléphone)", none: "aucune lecture : estimation facturée",
};
type Filter = "all" | "active" | "disputed" | "refunded" | "cancelled";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Toutes" }, { id: "active", label: "En cours" }, { id: "disputed", label: "Contestées" },
  { id: "refunded", label: "Remboursées" }, { id: "cancelled", label: "Annulées" },
];

function filterParams(f: Filter): AdminTripSearch {
  if (f === "active" || f === "cancelled") return { status: f };
  if (f === "disputed") return { disputed: true };
  if (f === "refunded") return { refunded: true };
  return {};
}

function TripsSearch() {
  const params = useSearchParams();
  const router = useRouter();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [filter, setFilter] = useState<Filter>((params.get("f") as Filter) ?? "all");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [rows, setRows] = useState<AdminTripRow[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const open = params.get("id");
  const riderId = params.get("rider") ?? undefined;
  const driverId = params.get("driver") ?? undefined;

  const search = useCallback(async (before?: string) => {
    setError(undefined);
    try {
      const r = await adminClient().admin.trips({ q: q.trim() || undefined, ...filterParams(filter), from: from || undefined, to: to || undefined, rider_id: riderId, driver_id: driverId, before });
      setRows((old) => (before ? [...(old ?? []), ...r.trips] : r.trips));
      setNext(r.next_before);
    } catch (e) { setError(String((e as Error).message ?? e)); }
  }, [q, filter, from, to, riderId, driverId]);
  // Filters apply at once; the search box on Enter.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void search(); }, [filter, from, to, riderId, driverId]);

  const show = (id: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (id) p.set("id", id); else p.delete("id");
    router.replace(`/trips?${p.toString()}`);
  };

  return (
    <>
      <h1>Courses</h1>
      <p className="sub">Cherchez par numéro de course (les 8 premiers caractères suffisent), téléphone, courriel, nom ou adresse.
        {riderId || driverId ? <> Filtré sur {riderId ? "un client" : "un chauffeur"} · <Link href="/trips">tout voir</Link></> : null}</p>
      <form className="card row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="q">Recherche</label>
          <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex. : 613 555-0101, 3fa85f64, Tremblay" style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <div><label htmlFor="from">Du</label><input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label htmlFor="to">Au</label><input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <button type="submit">Chercher</button>
      </form>
      <div style={{ display: "flex", gap: 8, margin: "12px 0" }}>
        {FILTERS.map((f) => <button key={f.id} className={f.id === filter ? undefined : "secondary"} onClick={() => setFilter(f.id)}>{f.label}</button>)}
      </div>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {open ? <TripPanel id={open} onClose={() => show(null)} /> : null}
      <div className="card">
        <table>
          <thead><tr><th>Demandée</th><th>Course</th><th>Client</th><th>Chauffeur</th><th>Trajet</th><th>Montant</th><th>Statut</th></tr></thead>
          <tbody>
            {(rows ?? []).map((t) => (
              <tr key={t.id} onClick={() => show(t.id)} style={{ cursor: "pointer", background: t.id === open ? "#eef4ff" : undefined }}>
                <td>{when(t.requested_at)}</td>
                <td><code>{t.id.slice(0, 8)}</code><br /><span className="sub">{t.service_type === "taxi" ? "Taxi" : "Colis"}</span></td>
                <td>{t.rider_name ?? "—"}<br /><span className="sub">{t.rider_phone ?? ""}</span></td>
                <td>{t.driver_name ?? "—"}<br /><span className="sub">{t.driver_phone ?? ""}</span></td>
                <td>{t.pickup_address ?? "—"}<br /><span className="sub">→ {t.dropoff_address ?? "—"}</span></td>
                <td>{t.charged_cents != null ? $(t.charged_cents) : <span className="sub">est. {$(t.estimate_cents)}</span>}
                  {t.refunded_cents ? <><br /><span className="sub">remb. {$(t.refunded_cents)}</span></> : null}</td>
                <td><span className="pill">{STATUS[t.status] ?? t.status}</span>{t.disputed ? <span className="pill" style={{ marginLeft: 6, background: "#fde2e1" }}>Contestée</span> : null}</td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={7}>Aucune course.</td></tr> : null}
            {!rows && !error ? <tr><td colSpan={7}>Chargement…</td></tr> : null}
          </tbody>
        </table>
        {next ? <div style={{ marginTop: 12 }}><button className="secondary" onClick={() => search(next)}>Plus anciennes</button></div> : null}
      </div>
    </>
  );
}

function TripPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [t, setT] = useState<AdminTripDetail>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setT(undefined); setError(undefined);
    adminClient().admin.trip(id).then(setT).catch((e) => setError(String(e.message ?? e)));
  }, [id]);
  if (error) return <div className="banner danger">Course {id.slice(0, 8)} : {error}</div>;
  if (!t) return <div className="card">Chargement…</div>;
  const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
  return (
    <div className="grid" style={{ marginBottom: 16 }}>
      <div className="card">
        <h2>Course <code>{t.id.slice(0, 8)}</code> · {STATUS[t.status] ?? t.status} <button className="secondary" style={{ float: "right" }} onClick={onClose}>Fermer</button></h2>
        <p className="sub"><code>{t.id}</code></p>
        <p>{t.service_type === "taxi" ? "Taxi" : `Colis (${t.parcel?.tier ?? "?"})`}{t.vehicle ? ` · ${t.vehicle.make} ${t.vehicle.model}, ${t.vehicle.plate}` : ""}</p>
        <p><strong>Départ :</strong> {t.pickup_address ?? `${t.pickup.lat.toFixed(5)}, ${t.pickup.lng.toFixed(5)}`}<br />
          <strong>Arrivée :</strong> {t.dropoff_address ?? `${t.dropoff.lat.toFixed(5)}, ${t.dropoff.lng.toFixed(5)}`}</p>
        <p>Demandée {when(t.requested_at)}{t.scheduled_for ? ` pour ${when(t.scheduled_for)}` : ""}<br />
          Départ {when(t.started_at)} · {t.cancelled_at ? `Annulée ${when(t.cancelled_at)}` : `Terminée ${when(t.completed_at)}`}</p>
        <p><strong>Client :</strong> {t.rider_name ?? "—"} {t.rider_phone ?? ""} · <Link href={`/trips?rider=${t.rider_id}`}>ses courses</Link><br />
          <strong>Chauffeur :</strong> {t.driver_name ?? "—"} {t.driver_phone ?? ""}{t.driver_id ? <> · <Link href={`/trips?driver=${t.driver_id}`}>ses courses</Link></> : null}</p>
      </div>
      <div className="card">
        <h2>Prix</h2>
        <p>Estimation {$(t.estimate_cents)} · Facturé {$(t.charged_cents)}{t.refunded_cents ? ` · Remboursé ${$(t.refunded_cents)}` : ""}</p>
        {t.meter ? (
          <p>Taximètre : {km(t.meter.distance_m)}, {Math.round(t.meter.wait_seconds / 60)} min d’attente<br />
            <span className="sub">{METER_SOURCE[t.meter.source] ?? t.meter.source}
              {t.meter.device ? ` · téléphone ${km(t.meter.device.distance_m)}` : ""}{t.meter.trail ? ` · tracé ${km(t.meter.trail.distance_m)}` : ""}</span></p>
        ) : null}
        <p className="sub">Tracé GPS : {t.trail.points} points{t.trail.first_at ? `, ${when(t.trail.first_at)} → ${when(t.trail.last_at)}` : ""}</p>
        {t.parcel ? <p className="sub">Destinataire {t.parcel.recipient_name ?? "—"} · preuve {t.parcel.pod_method ?? "—"} · livré {when(t.parcel.delivered_at)}</p> : null}
        <p>{t.disputed ? <span className="pill" style={{ background: "#fde2e1" }}>Paiement contesté auprès de la banque</span> : null}
          {t.receipt_number ? ` Reçu no ${t.receipt_number}` : ""}</p>
        <p><Link href={`/payments?trip=${t.id}`}>Paiement, reçu et remboursement →</Link></p>
      </div>
    </div>
  );
}

export default function TripsPage() {
  return <Suspense><TripsSearch /></Suspense>;
}
