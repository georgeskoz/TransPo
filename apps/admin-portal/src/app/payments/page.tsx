"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { errorText, lineLabel, money, type AdminTripPayments, type AdminTripRow, type Receipt } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

export default function PaymentsPage() {
  return <Suspense><Payments /></Suspense>;
}

function Payments() {
  const { lang, t } = useLang();
  const x = t.payments;
  const STATUS = x.status;
  const $ = (c: number) => money(c, lang);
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
  const [recent, setRecent] = useState<AdminTripRow[]>();
  const [disputes, setDisputes] = useState<AdminTripRow[]>();

  useEffect(() => {
    const api = adminClient().admin;
    api.trips({ status: "completed", limit: 12 }).then((r) => setRecent(r.trips)).catch(() => setRecent([]));
    api.disputes().then(setDisputes).catch(() => setDisputes([]));
  }, []);

  async function retryPayouts() {
    setBusy(true);
    try { const r = await adminClient().admin.retryPayouts(); setNotice(x.payoutsRetried(r.retried)); }
    catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }
  const pick = (id: string) => { setTripId(id); void load(id); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const when = (s: string) => new Date(s).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" });
  const list = (rows: AdminTripRow[] | undefined, empty: string) => (
    <table><tbody>
      {(rows ?? []).map((r) => (
        <tr key={r.id} onClick={() => pick(r.id)} style={{ cursor: "pointer", background: r.id === tripId ? "#eef4ff" : undefined }}>
          <td>{when(r.requested_at)}<br /><span className="sub"><code>{r.id.slice(0, 8)}</code> · {r.service_type === "taxi" ? t.common.taxi : t.common.parcelShort}</span></td>
          <td>{r.rider_name ?? "—"}<br /><span className="sub">{r.driver_name ?? ""}</span></td>
          <td style={{ textAlign: "right" }}><strong>{r.charged_cents != null ? $(r.charged_cents) : "—"}</strong>
            {r.refunded_cents ? <><br /><span className="sub">−{$(r.refunded_cents)}</span></> : null}</td>
        </tr>
      ))}
      {rows && rows.length === 0 ? <tr><td>{empty}</td></tr> : null}
      {!rows ? <tr><td>{t.common.loading}</td></tr> : null}
    </tbody></table>
  );

  async function load(id = tripId.trim()) {
    setError(undefined); setNotice(undefined);
    try {
      const api = adminClient().admin;
      setData(await api.tripPayments(id));
      setReceipt(await api.receipt(id).catch(() => null));
    } catch (e) { setData(undefined); setError(errorText(e, lang)); }
  }

  async function refund() {
    if (reason.trim().length < 3) return setNotice(x.giveReason);
    const cents = amount.trim() ? Math.round(Number(amount.replace(",", ".")) * 100) : undefined;
    if (cents !== undefined && !(cents > 0)) return setNotice(x.badAmount);
    setBusy(true);
    try {
      const r = await adminClient().admin.refund(tripId.trim(), { amount_cents: cents, reason: reason.trim(), reverse_driver: reverse });
      setNotice(x.refunded($(r.amount_cents), r.reversal_cents ? $(r.reversal_cents) : null));
      setAmount(""); setReason("");
      await load();
    } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (fromTrip) void load(fromTrip); }, [fromTrip]);

  const fare = data?.payments.find((p) => p.kind === "fare");
  const refundable = fare ? fare.captured_cents - fare.refunded_cents : 0;
  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">{x.intro}</p>
      <div className="card row">
        <div style={{ flex: 1 }}>
          <label htmlFor="trip">{x.tripId}</label>
          <input id="trip" value={tripId} onChange={(e) => setTripId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <button onClick={() => load()} disabled={!tripId.trim()}>{t.common.open}</button>
        <button className="secondary" disabled={busy} onClick={retryPayouts}>{x.retryPayouts}</button>
      </div>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      {data ? (
        <div className="grid">
          <div className="card">
            <h2>{x.payments}</h2>
            {data.payments.length === 0 ? <p className="sub">{x.noPayments}</p> : null}
            {data.payments.map((p) => (
              <p key={p.kind}>
                <strong>{x.kind[p.kind] ?? p.kind}</strong> · {STATUS[p.status] ?? p.status}
                {p.disputed ? <span className="pill" style={{ marginLeft: 8 }}>{x.dispute}</span> : null}<br />
                {x.amounts($(p.authorized_cents), $(p.captured_cents), $(p.refunded_cents))}
                {p.failure_code ? <><br />{x.declineReason} {errorText({ code: p.failure_code, status: 402 }, lang)} ({p.failure_code})</> : null}
              </p>
            ))}
            <h2>{x.transfers}</h2>
            {data.transfers.map((tr, i) => (
              <p key={i}>{x.transferKind[tr.kind] ?? tr.kind} · {STATUS[tr.status] ?? tr.status} · {$(tr.amount_cents - tr.reversed_cents - (tr.cash_offset_cents ?? 0))}
                {tr.reversed_cents ? x.clawedBack($(tr.reversed_cents)) : ""}
                {tr.cash_offset_cents ? x.cashKept($(tr.cash_offset_cents)) : ""}
                {tr.breakdown?.platform_fee_cents ? x.feeKept($(tr.breakdown.platform_fee_cents)) : ""}</p>
            ))}
          </div>
          <div className="card">
            <h2>{x.refund}</h2>
            <p className="sub">{x.refundable($(refundable))}</p>
            <div className="field"><label htmlFor="amt">{x.amount}</label>
              <input id="amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="field"><label htmlFor="why">{x.reason}</label>
              <textarea id="why" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={x.reasonPlaceholder} /></div>
            <label><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} /> {x.reverse}</label>
            <div style={{ marginTop: 12 }}><button className="danger" disabled={busy || refundable <= 0} onClick={refund}>{x.refund}</button></div>
          </div>
          {receipt ? (
            <div className="card">
              <h2>{x.receipt(receipt.receipt_number)}</h2>
              {receipt.lines.map((l) => <p key={l.code} style={{ margin: 2 }}>{x.lines[l.code] ?? (lang === "en" ? l.label_en : l.label_fr) ?? lineLabel(l.code, l.label, lang)} : {$(l.amount_cents)}</p>)}
              <p><strong>{x.total($(receipt.total_cents))}</strong> ({receipt.fare_basis === "meter"
                ? x.basisMeter(receipt.meter ? `${(receipt.meter.distance_m / 1000).toLocaleString(lang === "en" ? "en-CA" : "fr-CA", { maximumFractionDigits: 1 })} km` : null, receipt.meter ? Math.round(receipt.meter.wait_seconds / 60) : null, $(receipt.estimate_total_cents))
                : receipt.fare_basis === "estimate" ? x.basisEstimate : x.basisUpfront($(receipt.estimate_total_cents))})</p>
              <p className="sub">{x.net($(receipt.net_paid_cents))}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="grid" style={{ marginTop: 18 }}>
        <div className="card">
          <div className="card-head"><h2>{x.recent}</h2></div>
          <p className="sub" style={{ marginBottom: 8 }}>{x.pickHint}</p>
          {list(recent, t.trips.empty)}
        </div>
        <div className="card">
          <div className="card-head"><h2>{x.disputes}</h2></div>
          {list(disputes, x.noDisputes)}
        </div>
      </div>
    </>
  );
}
