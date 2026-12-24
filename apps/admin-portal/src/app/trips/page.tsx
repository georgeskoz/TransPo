"use client";
import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { driverNumber, errorText, money, type AdminTripDetail, type AdminTripRow, type AdminTripSearch } from "@transpo/client";
import { ReasonPills } from "../ratings/rating-cell";
import { adminClient } from "../api";
import { DispatchCard } from "./dispatch";
import { tag, useLang } from "../i18n";

type Filter = "all" | "active" | "disputed" | "refunded" | "cancelled";
const FILTERS: Filter[] = ["all", "active", "disputed", "refunded", "cancelled"];

function filterParams(f: Filter): AdminTripSearch {
  if (f === "active" || f === "cancelled") return { status: f };
  if (f === "disputed") return { disputed: true };
  if (f === "refunded") return { refunded: true };
  return {};
}

function TripsSearch() {
  const { lang, t: tt } = useLang();
  const x = tt.trips;
  const STATUS = x.status;
  const $ = (c: number | null | undefined) => (c == null ? "—" : money(c, lang));
  const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" }) : "—");
  const params = useSearchParams();
  const router = useRouter();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [filter, setFilter] = useState<Filter>((params.get("f") as Filter) ?? "all");
  const [from, setFrom] = useState(params.get("from") ?? ""); const [to, setTo] = useState("");
  const service = (params.get("s") as "taxi" | "parcel" | null) ?? undefined;
  const [rows, setRows] = useState<AdminTripRow[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const open = params.get("id");
  const riderId = params.get("rider") ?? undefined;
  const driverId = params.get("driver") ?? undefined;

  const search = useCallback(async (before?: string) => {
    setError(undefined);
    try {
      const r = await adminClient().admin.trips({ q: q.trim() || undefined, ...filterParams(filter), service_type: service, from: from || undefined, to: to || undefined, rider_id: riderId, driver_id: driverId, before });
      setRows((old) => (before ? [...(old ?? []), ...r.trips] : r.trips));
      setNext(r.next_before);
    } catch (e) { setError(errorText(e, lang)); }
  }, [q, filter, from, to, riderId, driverId, service, lang]);
  // Filters apply at once; the search box on Enter.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void search(); }, [filter, from, to, riderId, driverId, service]);
  useEffect(() => { const f = params.get("f") as Filter | null; if (f) setFilter(f); }, [params]);

  const setService = (v: "taxi" | "parcel" | undefined) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set("s", v); else p.delete("s");
    router.replace(`/trips?${p.toString()}`);
  };
  const show = (id: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (id) p.set("id", id); else p.delete("id");
    router.replace(`/trips?${p.toString()}`);
  };

  return (
    <>
      <h1>{service === "parcel" ? tt.nav.deliveries : tt.nav.trips}</h1>
      <p className="sub">{x.intro}
        {riderId || driverId ? <> {x.filteredOn(!!riderId)} · <Link href="/trips">{x.seeAll}</Link></> : null}</p>
      <form className="card row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="q">{x.search}</label>
          <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={x.placeholder} style={{ width: "100%", padding: "8px 10px" }} />
        </div>
        <div><label htmlFor="from">{x.from}</label><input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label htmlFor="to">{x.to}</label><input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <button type="submit">{tt.common.search}</button>
      </form>
      <div style={{ display: "flex", gap: 8, margin: "12px 0", flexWrap: "wrap" }}>
        {FILTERS.map((f) => <button key={f} className={f === filter ? undefined : "secondary"} onClick={() => setFilter(f)}>{x.filters[f]}</button>)}
        <select aria-label={x.services.all} value={service ?? ""} onChange={(e) => setService((e.target.value || undefined) as "taxi" | "parcel" | undefined)}
          style={{ marginLeft: "auto", padding: "8px 10px", borderRadius: 10, border: "1.5px solid var(--line)", font: "inherit" }}>
          <option value="">{x.services.all}</option><option value="taxi">{x.services.taxi}</option><option value="parcel">{x.services.parcel}</option>
        </select>
      </div>
      {error ? <div className="banner danger">{tt.common.api} : {error}</div> : null}
      {open ? <TripPanel id={open} onClose={() => show(null)} onChanged={() => void search()} /> : null}
      <div className="card">
        <table>
          <thead><tr><th>{x.cols.requested}</th><th>{x.cols.trip}</th><th>{x.cols.rider}</th><th>{x.cols.driver}</th><th>{x.cols.route}</th><th>{x.cols.amount}</th><th>{x.cols.status}</th></tr></thead>
          <tbody>
            {(rows ?? []).map((t) => (
              <tr key={t.id} onClick={() => show(t.id)} style={{ cursor: "pointer", background: t.id === open ? "#eef4ff" : undefined }}>
                <td>{when(t.requested_at)}</td>
                <td><code>{t.id.slice(0, 8)}</code><br /><span className="sub">{t.service_type === "taxi" ? tt.common.taxi : tt.common.parcelShort}</span></td>
                <td>{t.street_hail ? x.streetHail : t.rider_name ?? "—"}<br /><span className="sub">{t.rider_phone ?? ""}</span></td>
                <td>{t.driver_number != null ? <strong>#{driverNumber(t.driver_number)} </strong> : null}{t.driver_name ?? "—"}<br /><span className="sub">{t.driver_phone ?? ""}</span></td>
                <td>{t.pickup_address ?? "—"}<br /><span className="sub">→ {t.dropoff_address ?? "—"}</span></td>
                <td>{t.charged_cents != null ? $(t.charged_cents) : <span className="sub">{x.est} {$(t.estimate_cents)}</span>}
                  {t.refunded_cents ? <><br /><span className="sub">{x.refundedShort} {$(t.refunded_cents)}</span></> : null}</td>
                <td><span className={`status ${t.status}`}>{STATUS[t.status] ?? t.status}</span>
                  {t.cancel_reason ? <><br /><span className="sub">{tt.cancel.reasons[t.cancel_reason] ?? t.cancel_reason}</span></> : null}{t.disputed ? <span className="pill" style={{ marginLeft: 6, background: "#fde2e1" }}>{x.disputed}</span> : null}</td>
              </tr>
            ))}
            {rows && rows.length === 0 ? <tr><td colSpan={7}>{x.empty}</td></tr> : null}
            {!rows && !error ? <tr><td colSpan={7}>{tt.common.loading}</td></tr> : null}
          </tbody>
        </table>
        {next ? <div style={{ marginTop: 12 }}><button className="secondary" onClick={() => search(next)}>{x.older}</button></div> : null}
      </div>
    </>
  );
}

function TripPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [version, setVersion] = useState(0);
  const { lang, t: tt } = useLang();
  const x = tt.trips;
  const STATUS = x.status;
  const $ = (c: number | null | undefined) => (c == null ? "—" : money(c, lang));
  const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" }) : "—");
  const [t, setT] = useState<AdminTripDetail>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setT(undefined); setError(undefined);
    adminClient().admin.trip(id).then(setT).catch((e) => setError(errorText(e, lang)));
  }, [id, lang, version]);
  if (error) return <div className="banner danger">{x.trip} {id.slice(0, 8)} : {error}</div>;
  if (!t) return <div className="card">{tt.common.loading}</div>;
  const km = (m: number) => `${(m / 1000).toLocaleString(tag(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;
  return (
    <div className="grid" style={{ marginBottom: 16 }}>
      <div className="card">
        <h2>{x.trip} <code>{t.id.slice(0, 8)}</code> · {STATUS[t.status] ?? t.status} <button className="secondary" style={{ float: "right" }} onClick={onClose}>{tt.common.close}</button></h2>
        <p className="sub"><code>{t.id}</code></p>
        <p>{t.service_type === "taxi" ? tt.common.taxi : x.parcelTier(t.parcel?.tier ?? "?")}{t.vehicle ? ` · ${t.vehicle.make} ${t.vehicle.model}, ${t.vehicle.plate}` : ""}</p>
        <p><strong>{x.pickup}</strong> {t.pickup_address ?? `${t.pickup.lat.toFixed(5)}, ${t.pickup.lng.toFixed(5)}`}<br />
          {(t.stops ?? []).map((st, i) => <span key={i}><strong>{x.stop(i + 1)}</strong> {st.address ?? `${st.lat.toFixed(5)}, ${st.lng.toFixed(5)}`}<br /></span>)}
          <strong>{x.dropoff}</strong> {t.dropoff_address ?? `${t.dropoff.lat.toFixed(5)}, ${t.dropoff.lng.toFixed(5)}`}</p>
        {t.destination_changes?.length ? (
          <p className="sub">{t.destination_changes.map((c, i) => (
            <span key={i}>{c.kind === "stop_added" ? x.stopAdded(when(c.at), c.to_address ?? `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`, $(c.estimate_cents))
              : x.destChanged(when(c.at), c.from_address ?? "—", c.to_address ?? `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`, $(c.estimate_cents))}<br /></span>
          ))}</p>
        ) : null}
        <p>{x.requestedAt(when(t.requested_at), t.scheduled_for ? when(t.scheduled_for) : null)}<br />
          {x.startedAt(when(t.started_at))} · {t.cancelled_at ? x.cancelledAt(when(t.cancelled_at)) : x.completedAt(when(t.completed_at))}</p>
        <p><strong>{x.rider}</strong> {t.street_hail ? <>{x.streetHail}{t.payment_method ? ` · ${t.payment_method === "cash" ? x.paidCash : x.paidCard}` : ""}</> : <>{t.rider_name ?? "—"} {t.rider_phone ?? ""} · <Link href={`/trips?rider=${t.rider_id}`}>{x.theirTrips}</Link></>}<br />
          <strong>{x.driver}</strong> {t.driver_number != null ? `#${driverNumber(t.driver_number)} ` : ""}{t.driver_name ?? "—"} {t.driver_phone ?? ""}{t.driver_id ? <> · <Link href={`/trips?driver=${t.driver_id}`}>{x.theirTrips}</Link></> : null}</p>
        {t.passenger ? <p><strong>{x.passenger}</strong> {t.passenger.name ?? "—"} {t.passenger.phone ?? ""} <span className="sub">{x.orderedForOther}</span></p> : null}
        {t.pickup_timing?.has_pet || t.pickup_timing?.extra_cargo ? (
          <p>{x.rideOptions}: <strong>{[t.pickup_timing.has_pet && [x.pet, t.pickup_timing.pet_size && x.petSizes[t.pickup_timing.pet_size], t.pickup_timing.pet_note].filter(Boolean).join(", "), t.pickup_timing.extra_cargo && x.extraCargo].filter(Boolean).join(" · ")}</strong></p>
        ) : null}
        {t.group?.length ? (
          <p><strong>{x.groupTitle(t.group.length)}</strong><br />
            {t.group.map((g) => (
              <span key={g.id}>{g.id === t.id ? <strong>{x.groupTaxi(g.seq)}</strong> : <Link href={`/trips?id=${g.id}`}>{x.groupTaxi(g.seq)}</Link>}
                {" "}· {STATUS[g.status] ?? g.status}{g.driver_name ? ` · ${g.driver_number != null ? `#${driverNumber(g.driver_number)} ` : ""}${g.driver_name}` : ""}{g.passenger_name ? ` · ${g.passenger_name}` : ""}<br /></span>
            ))}</p>
        ) : null}
      </div>
      <div className="card">
        <h2>{x.price}</h2>
        <p>{x.prices($(t.estimate_cents), $(t.charged_cents), t.refunded_cents ? $(t.refunded_cents) : null)}</p>
        {t.meter ? (
          <p>{x.meter(km(t.meter.distance_m), Math.round(t.meter.wait_seconds / 60))}<br />
            <span className="sub">{x.meterSource[t.meter.source] ?? t.meter.source}
              {t.meter.device ? ` · ${x.phone} ${km(t.meter.device.distance_m)}` : ""}{t.meter.trail ? ` · ${x.trail} ${km(t.meter.trail.distance_m)}` : ""}</span></p>
        ) : null}
        <p className="sub">{x.gps(t.trail.points, t.trail.first_at ? `, ${when(t.trail.first_at)} → ${when(t.trail.last_at)}` : "")}</p>
        {t.parcel ? <p className="sub">{x.parcel(t.parcel.recipient_name ?? "—", t.parcel.pod_method ?? "—", when(t.parcel.delivered_at))}<br />
          {t.parcel.pickup_contact ? <>{x.parcelContacts([t.parcel.pickup_contact.name, t.parcel.pickup_contact.phone].filter(Boolean).join(" "), t.parcel.recipient_phone ?? "—")}<br /></> : null}
          {t.parcel.label_code ? <>{x.parcelLabel(t.parcel.label_code, t.parcel.boxes ?? 1)}<br /></> : null}
          {t.parcel.sender_confirmed_at ? x.parcelDeclared(t.parcel.contents ?? "—", when(t.parcel.sender_confirmed_at)) : x.parcelNotDeclared}
          {t.parcel.pickup_photo_url ? <><br /><a href={adminClient().mediaUrl(t.parcel.pickup_photo_url)!} target="_blank" rel="noreferrer">{x.parcelPickupPhoto}</a></> : null}
          {t.parcel.dropoff_photo_url ? <><br /><a href={adminClient().mediaUrl(t.parcel.dropoff_photo_url)!} target="_blank" rel="noreferrer">{x.parcelDropoffPhoto}</a></> : null}</p> : null}
        <p>{t.disputed ? <span className="pill" style={{ background: "#fde2e1" }}>{x.disputedBank}</span> : null}
          {t.receipt_number ? x.receipt(t.receipt_number) : ""}</p>
        <p><Link href={`/payments?trip=${t.id}`}>{x.paymentLink}</Link></p>
        {t.status === "completed" ? (
          <p className="sub">
            {tt.ratings.ofDriver} {t.ratings?.of_driver ? `${t.ratings.of_driver.stars} ★${t.ratings.of_driver.comment ? ` ${tt.drivers.quoted(t.ratings.of_driver.comment)}` : ""}` : tt.ratings.notRated} <ReasonPills reasons={t.ratings?.of_driver?.reasons} /><br />
            {tt.ratings.ofRider} {t.ratings?.of_rider ? `${t.ratings.of_rider.stars} ★${t.ratings.of_rider.comment ? ` ${tt.drivers.quoted(t.ratings.of_rider.comment)}` : ""}` : tt.ratings.notRated} <ReasonPills reasons={t.ratings?.of_rider?.reasons} />
          </p>
        ) : null}
      </div>
      {t.cancellations?.length ? (
        <div className="card">
          <h2>{tt.cancel.title}</h2>
          <ul className="todo">
            {t.cancellations.map((c, i) => (
              <li key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                <strong>{tt.cancel.who[c.cancelled_by]} · {tt.cancel.reasons[c.reason] ?? c.reason}</strong>
                {" · "}{when(c.created_at)} · {tt.cancel.at(STATUS[c.trip_status] ?? c.trip_status)} · {tt.cancel.outcome[c.outcome]}
                {c.driver_name ? <> · {c.driver_id ? <Link href={`/driver?id=${c.driver_id}`}>{tt.cancel.driverName(c.driver_name)}</Link> : tt.cancel.driverName(c.driver_name)}</> : null}
                {c.note ? <><br /><span className="sub">{c.note}</span></> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {t.no_driver ? (
        <div className="card">
          <h2>{tt.noDriver.title}</h2>
          <p><strong>{tt.noDriver.reasons[t.no_driver.reason] ?? t.no_driver.reason}</strong></p>
          {t.no_driver.diagnosis ? (
            <ul className="todo">
              {t.no_driver.diagnosis.drivers.map((d) => (
                <li key={d.driver_id} style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}>
                  <Link href={`/driver?id=${d.driver_id}`}>{d.driver_number != null ? `#${String(d.driver_number).padStart(2, "0")} ` : ""}{d.name ?? d.driver_id.slice(0, 8)}</Link>
                  {" · "}<strong>{tt.noDriver.issues[d.issue] ?? d.issue}</strong>
                  {d.distance_m != null || d.seen_sec_ago != null ? <span className="sub"> · {tt.noDriver.detail(d.distance_m != null ? (d.distance_m / 1000).toFixed(1) : null, d.seen_sec_ago ?? null)}</span> : null}
                </li>
              ))}
            </ul>
          ) : <p className="sub">{tt.noDriver.old}</p>}
        </div>
      ) : null}
      <DispatchCard trip={t} onChanged={() => { setVersion((v) => v + 1); onChanged(); }} />
    </div>
  );
}

export default function TripsPage() {
  return <Suspense><TripsSearch /></Suspense>;
}
