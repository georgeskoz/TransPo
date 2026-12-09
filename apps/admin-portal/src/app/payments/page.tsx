"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { money, type AdminTripPayments, type Receipt } from "@transpo/client";
import { adminClient } from "../api";

const STATUS: Record<string, string> = {
  pending: "En attente", requires_action: "Vérification bancaire", authorized: "Montant réservé", captured: "Payé",
  cancelled: "Réservation libérée", failed: "Refusé", held: "En attente (versements non configurés)", sent: "Versé", succeeded: "Remboursé",
};
const $ = (c: number) => money(c, "fr");
const LINE: Record<string, string> = { FARE: "Course", TIP: "Pourboire", QC_REDEVANCE: "Redevance (QC)" };

export default function PaymentsPage() {
  return <Suspense><Payments /></Suspense>;
}

function Payments() {
  // Opened from a trip in "Courses": /payments?trip=<id>
  const fromTrip = useSearchParams().get("trip") ?? "";
  const [tripId, setTripId] = useState(fromTrip);
  const [data, setData] = useState<AdminTripPayments>();
  const [receipt, setReceipt] = useState<Receipt | null>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [reverse, setReverse] = useState(true);
  const [busy, setBusy] = useState(false);

  async function load(id = tripId.trim()) {
    setError(undefined); setNotice(undefined);
    try {
      const api = adminClient().admin;
      setData(await api.tripPayments(id));
      setReceipt(await api.receipt(id).catch(() => null));
    } catch (e) { setData(undefined); setError(String((e as Error).message ?? e)); }
  }

  async function refund() {
    if (reason.trim().length < 3) return setNotice("Indiquez la raison du remboursement.");
    const cents = amount.trim() ? Math.round(Number(amount.replace(",", ".")) * 100) : undefined;
    if (cents !== undefined && !(cents > 0)) return setNotice("Montant invalide.");
    setBusy(true);
    try {
      const r = await adminClient().admin.refund(tripId.trim(), { amount_cents: cents, reason: reason.trim(), reverse_driver: reverse });
      setNotice(`Remboursé ${$(r.amount_cents)}${r.reversal_cents ? `, dont ${$(r.reversal_cents)} repris au chauffeur` : ", absorbé par la plateforme"}.`);
      setAmount(""); setReason("");
      await load();
    } catch (e) { setNotice(`Erreur : ${String((e as Error).message ?? e)}`); } finally { setBusy(false); }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (fromTrip) void load(fromTrip); }, [fromTrip]);

  const fare = data?.payments.find((p) => p.kind === "fare");
  const refundable = fare ? fare.captured_cents - fare.refunded_cents : 0;
  return (
    <>
      <h1>Paiements et remboursements</h1>
      <p className="sub">Retrouvez une course par son identifiant pour voir le paiement, le versement au chauffeur et le reçu, ou faire un remboursement.</p>
      <div className="card row">
        <div style={{ flex: 1 }}>
          <label htmlFor="trip">Identifiant de la course</label>
          <input id="trip" value={tripId} onChange={(e) => setTripId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <button onClick={() => load()} disabled={!tripId.trim()}>Ouvrir</button>
      </div>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      {data ? (
        <div className="grid">
          <div className="card">
            <h2>Paiements</h2>
            {data.payments.length === 0 ? <p className="sub">Aucun paiement.</p> : null}
            {data.payments.map((p) => (
              <p key={p.kind}>
                <strong>{p.kind === "fare" ? "Course" : p.kind === "fare_extra" ? "Course (taximètre au-delà de la réserve)" : "Pourboire"}</strong> · {STATUS[p.status] ?? p.status}
                {p.disputed ? <span className="pill" style={{ marginLeft: 8 }}>Contestation</span> : null}<br />
                Réservé {$(p.authorized_cents)} · Débité {$(p.captured_cents)} · Remboursé {$(p.refunded_cents)}
                {p.failure_code ? <><br />Motif du refus : {p.failure_code}</> : null}
              </p>
            ))}
            <h2>Versements au chauffeur</h2>
            {data.transfers.map((t, i) => (
              <p key={i}>{t.kind === "fare" ? "Course" : t.kind === "fare_extra" ? "Course (complément)" : "Pourboire"} · {STATUS[t.status] ?? t.status} · {$(t.amount_cents - t.reversed_cents)}
                {t.reversed_cents ? ` (repris ${$(t.reversed_cents)})` : ""}
                {t.breakdown?.platform_fee_cents ? ` · frais TransPo retenus ${$(t.breakdown.platform_fee_cents)}` : ""}</p>
            ))}
          </div>
          <div className="card">
            <h2>Rembourser</h2>
            <p className="sub">Remboursable : {$(refundable)}</p>
            <div className="field"><label htmlFor="amt">Montant ($), vide = tout</label>
              <input id="amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="field"><label htmlFor="why">Raison</label>
              <textarea id="why" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. : détour du chauffeur" /></div>
            <label><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} /> Reprendre la même part au chauffeur</label>
            <div style={{ marginTop: 12 }}><button className="danger" disabled={busy || refundable <= 0} onClick={refund}>Rembourser</button></div>
          </div>
          {receipt ? (
            <div className="card">
              <h2>Reçu no {receipt.receipt_number}</h2>
              {receipt.lines.map((l) => <p key={l.code} style={{ margin: 2 }}>{LINE[l.code] ?? l.label} : {$(l.amount_cents)}</p>)}
              <p><strong>Total : {$(receipt.total_cents)}</strong> ({receipt.fare_basis === "meter" ? `taximètre${receipt.meter ? ` ${(receipt.meter.distance_m / 1000).toFixed(1)} km, ${Math.round(receipt.meter.wait_seconds / 60)} min d’attente` : ""} · estimation ${$(receipt.estimate_total_cents)}` : receipt.fare_basis === "estimate" ? "aucune lecture du taximètre : estimation facturée" : `prix fixe ${$(receipt.estimate_total_cents)}`})</p>
              <p className="sub">Net payé après remboursements et pourboire : {$(receipt.net_paid_cents)}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
