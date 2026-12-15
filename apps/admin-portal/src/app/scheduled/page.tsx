"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createGeoProvider, errorText, type AdminDriver, type AdminScheduledTrip, type GeoResult, type GeoSuggestion } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";
import { DEMO_MODE } from "../../demo/mode";

/**
 * Rides booked ahead (Mr. Kozah 2026-12-15): list, book for a rider (phone bookings), change the time,
 * pick the driver ahead, dispatch now, cancel. Every action is logged on the trip (see its detail).
 */
export default function ScheduledPage() {
  const { lang, t } = useLang();
  const x = t.scheduled;
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<AdminScheduledTrip[]>();
  const [drivers, setDrivers] = useState<AdminDriver[]>([]);
  const [notice, setNotice] = useState<{ tone: "" | "danger"; text: string }>();
  const [busy, setBusy] = useState(false);
  const when = useCallback((s: string | null) => (s ? new Date(s).toLocaleString(tag(lang), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"), [lang]);

  const load = useCallback(() => {
    adminClient().admin.scheduled(days).then((r) => setRows(r.trips)).catch((e) => setNotice({ tone: "danger", text: errorText(e, lang) }));
  }, [days, lang]);
  useEffect(load, [load]);
  useEffect(() => {
    adminClient().admin.drivers("approved").then((d) => setDrivers(d.filter((v) => v.taxi_approved))).catch(() => undefined);
  }, []);

  async function run(f: () => Promise<string>) {
    setBusy(true); setNotice(undefined);
    try { setNotice({ tone: "", text: await f() }); load(); } catch (e) { setNotice({ tone: "danger", text: errorText(e, lang) }); } finally { setBusy(false); }
  }
  const a = adminClient().admin;

  return (
    <>
      <h1>{t.nav.scheduled}</h1>
      <p className="sub">{x.intro}</p>
      {notice ? <div className={`banner ${notice.tone}`.trim()}>{notice.text}</div> : null}
      <BookForm busy={busy} onBook={(p) => run(async () => { const r = await a.bookScheduled(p); return x.booked(when(r.scheduled_for ?? null)); })} />
      <div className="card">
        <div className="card-head">
          <h2>{t.nav.scheduled}</h2>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={x.days(days)}>
            {[1, 7, 30, 90].map((n) => <option key={n} value={n}>{x.days(n)}</option>)}
          </select>
        </div>
        {!rows ? <p>{t.common.loading}</p> : !rows.length ? <p className="sub">{x.none}</p> : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{x.when}</th><th>{x.rider}</th><th>{x.route}</th><th>{x.driver}</th><th>{x.status}</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <Row key={r.id} r={r} when={when} drivers={drivers} busy={busy}
                    onTime={(at) => run(async () => { await a.rescheduleTrip(r.id, at, window.prompt(x.reasonPrompt) || undefined); return x.changed; })}
                    onPick={(id) => run(async () => { await a.preassignTrip(r.id, id, window.prompt(x.reasonPrompt) || undefined); return id ? x.picked : x.cleared; })}
                    onDispatch={() => {
                      if (!window.confirm(x.confirmDispatch)) return;
                      const reason = window.prompt(x.reasonPrompt) || undefined;
                      void run(async () => x.dispatchedNow(x.results[(await a.dispatchNow(r.id, reason)).result] ?? ""));
                    }}
                    onCancel={() => {
                      const reason = window.prompt(x.cancelPrompt)?.trim();
                      if (reason) void run(async () => { await a.cancelTrip(r.id, reason); return x.cancelled; });
                    }} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function Row({ r, when, drivers, busy, onTime, onPick, onDispatch, onCancel }: {
  r: AdminScheduledTrip; when: (s: string | null) => string; drivers: AdminDriver[]; busy: boolean;
  onTime: (iso: string) => void; onPick: (id: string | null) => void; onDispatch: () => void; onCancel: () => void;
}) {
  const { t } = useLang();
  const x = t.scheduled;
  const [editing, setEditing] = useState<"time" | "driver" | null>(null);
  const [time, setTime] = useState(toLocalInput(r.scheduled_for));
  const [pick, setPick] = useState(r.preassigned_driver_id ?? "");
  const waiting = r.status === "requested" && !r.dispatched_at;
  const open = ["requested", "matched", "arrived"].includes(r.status);
  return (
    <tr>
      <td><strong>{when(r.scheduled_for)}</strong><br /><span className="sub">{x.offers} {when(r.dispatch_at)}{r.reminded_at ? ` · ${x.reminded}` : ""}</span></td>
      <td>{r.rider_name ?? "—"}<br /><span className="sub">{r.rider_phone ?? ""}</span></td>
      <td>{r.pickup_address ?? "—"} → {r.dropoff_address ?? "—"}
        {r.passengers ? <><br /><span className="pill">{x.passengers(r.passengers)}</span></> : null}
        {r.booked_by_name ? <><br /><span className="sub">{x.bookedBy(r.booked_by_name)}</span></> : null}</td>
      <td>{r.driver_name ?? (r.preassigned_driver_name ? x.preassigned(r.preassigned_driver_name) : "—")}</td>
      <td>{waiting ? x.waiting : (t.trips.status as Record<string, string>)[r.status] ?? r.status}</td>
      <td style={{ minWidth: 220 }}>
        {editing === "time" ? (
          <div className="row" style={{ gap: 6 }}>
            <input type="datetime-local" aria-label={x.newTime} value={time} onChange={(e) => setTime(e.target.value)} />
            <button disabled={busy || !time} onClick={() => { onTime(new Date(time).toISOString()); setEditing(null); }}>{x.save}</button>
            <button className="secondary" onClick={() => setEditing(null)}>{t.common.cancel}</button>
          </div>
        ) : editing === "driver" ? (
          <div className="row" style={{ gap: 6 }}>
            <select aria-label={x.pickDriver} value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">{x.noPick}</option>
              {drivers.map((d) => <option key={d.id} value={d.id}>{d.full_name ?? d.phone ?? d.id.slice(0, 8)}</option>)}
            </select>
            <button disabled={busy} onClick={() => { onPick(pick || null); setEditing(null); }}>{x.save}</button>
            <button className="secondary" onClick={() => setEditing(null)}>{t.common.cancel}</button>
          </div>
        ) : (
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {waiting ? <button className="secondary" disabled={busy} onClick={() => setEditing("time")}>{x.change}</button> : null}
            {waiting ? <button className="secondary" disabled={busy} onClick={() => setEditing("driver")}>{x.pick}</button> : null}
            {waiting ? <button disabled={busy} onClick={onDispatch}>{x.dispatchNow}</button> : null}
            {open ? <button className="danger" disabled={busy} onClick={onCancel}>{x.cancel}</button> : null}
            <Link href={`/trips?id=${r.id}`}>{x.open}</Link>
          </div>
        )}
      </td>
    </tr>
  );
}

type Place = { label: string; lat: number; lng: number };

function BookForm({ busy, onBook }: { busy: boolean; onBook: (p: Parameters<ReturnType<typeof adminClient>["admin"]["bookScheduled"]>[0]) => void }) {
  const { lang, t } = useLang();
  const x = t.scheduled;
  const [phone, setPhone] = useState("");
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [pickupAt, setPickupAt] = useState("");
  const [arriveBy, setArriveBy] = useState("");
  const [party, setParty] = useState("");
  const [err, setErr] = useState<string>();
  async function submit() {
    setErr(undefined);
    if (!pickupAt && !arriveBy) { setErr(x.pickupOrArrive); return; }
    let scheduled = pickupAt ? new Date(pickupAt).toISOString() : "";
    if (!scheduled) {
      // "Arrive by": the API works out the pickup from the trip time and the market's margin.
      try {
        const q = await adminClient().quote({ service_type: "taxi", operator_type: "taxi", pickup: from!, dropoff: to!, arrive_by: new Date(arriveBy).toISOString() } as never);
        if (q.schedule?.error) { setErr(errorText({ code: q.schedule.error }, lang)); return; }
        scheduled = q.schedule!.pickup_at;
      } catch (e) { setErr(errorText(e, lang)); return; }
    }
    onBook({
      rider_phone: phone, pickup: { lat: from!.lat, lng: from!.lng }, dropoff: { lat: to!.lat, lng: to!.lng },
      pickup_address: from!.label, dropoff_address: to!.label, scheduled_for: scheduled, ...(party ? { passengers: Number(party) } : {}),
    });
  }
  return (
    <details className="card">
      <summary><strong>{x.newTitle}</strong></summary>
      <div className="field"><label htmlFor="sb-phone">{x.phone}</label><input id="sb-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
      <AddressField id="sb-from" label={x.from} value={from} onChange={setFrom} />
      <AddressField id="sb-to" label={x.to} value={to} onChange={setTo} />
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <div className="field"><label htmlFor="sb-at">{x.pickupAt}</label><input id="sb-at" type="datetime-local" value={pickupAt} onChange={(e) => { setPickupAt(e.target.value); if (e.target.value) setArriveBy(""); }} /></div>
        <div className="field"><label htmlFor="sb-arrive">{x.arriveBy}</label><input id="sb-arrive" type="datetime-local" value={arriveBy} onChange={(e) => { setArriveBy(e.target.value); if (e.target.value) setPickupAt(""); }} /></div>
        <div className="field"><label htmlFor="sb-party">{x.party}</label><input id="sb-party" inputMode="numeric" value={party} onChange={(e) => setParty(e.target.value.replace(/[^0-9]/g, "").slice(0, 1))} /></div>
      </div>
      {err ? <p className="err">{err}</p> : null}
      <button disabled={busy || !phone.trim() || !from || !to} onClick={() => { void submit(); }}>{x.book}</button>
    </details>
  );
}

/** Address search through the API's maps proxy (demo: built-in places). */
function AddressField({ id, label, value, onChange }: { id: string; label: string; value?: Place; onChange: (p?: Place) => void }) {
  const { lang, t } = useLang();
  const geo = useMemo(() => createGeoProvider(DEMO_MODE ? { provider: "demo" } : { provider: "api", apiUrl: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000" }), []);
  const [text, setText] = useState(value?.label ?? "");
  const [hits, setHits] = useState<GeoSuggestion[]>([]);
  useEffect(() => {
    if (!text.trim() || text === value?.label) { setHits([]); return; }
    const c = new AbortController();
    const h = setTimeout(() => { geo.search(text, { locale: lang, signal: c.signal }).then(setHits).catch(() => setHits([])); }, 300);
    return () => { clearTimeout(h); c.abort(); };
  }, [text, geo, lang, value?.label]);
  async function choose(s: GeoSuggestion) {
    const p: GeoResult = await geo.resolve(s, { locale: lang });
    onChange({ label: p.label, lat: p.lat, lng: p.lng });
    setText(p.label); setHits([]);
  }
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={text} placeholder={t.scheduled.search} onChange={(e) => { setText(e.target.value); onChange(undefined); }} autoComplete="off" />
      {hits.length ? (
        <ul className="todo" style={{ border: "1px solid var(--line)", borderRadius: 8, marginTop: 4 }}>
          {hits.slice(0, 6).map((h) => <li key={h.id} style={{ padding: 6, cursor: "pointer" }} onClick={() => { void choose(h); }}>{h.label}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

/** ISO -> value for <input type="datetime-local"> in the browser's time zone. */
function toLocalInput(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
