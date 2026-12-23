"use client";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { driverNumber, errorText, money, type AdminDriverProfile, type DriverEvent } from "@transpo/client";
import { ReasonPills } from "../ratings/rating-cell";
import { adminClient } from "../api";
import { approveDriver } from "../drivers/approve";
import { tag, useLang } from "../i18n";
import { AccountActions } from "../people/account-actions";
import { DriverInspectionsCard } from "../inspections/driver-card";
import { ProfileEditor, VehicleEditor } from "./edit-forms";
import { DriverPhoto } from "./photo";

type Tab = "overview" | "trips" | "money" | "documents" | "inspection" | "history";

/**
 * One driver on one page, in tabs: overview (profile, ratings, acceptance, hours online, car, staff notes),
 * trips, money (earnings by month, payout account, transfers), documents and history (status changes and
 * every staff action). Documents are hidden from accounting and dispatch staff, money from dispatch staff:
 * the API leaves them out (null) for those roles.
 */
function DriverProfile() {
  const { lang, t } = useLang();
  const x = t.driver;
  const id = useSearchParams().get("id") ?? "";
  const [p, setP] = useState<AdminDriverProfile | null>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<"profile" | "car" | null>(null);
  const edited = (msg: string) => { setEditing(null); setNotice(msg); load(); };
  const $ = (c: number | null | undefined) => (c == null ? "—" : money(c, lang));
  const date = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString(tag(lang)) : "—");
  const dateTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(tag(lang), { dateStyle: "medium", timeStyle: "short" }) : "—");
  const pct = (r: number | null | undefined) => (r == null ? "—" : `${Math.round(r * 100)} %`);
  const hrs = (sec: number) => x.hours(Math.floor(sec / 3600), Math.floor((sec % 3600) / 60));
  const num = (n: number, digits = 0) => n.toLocaleString(tag(lang), { maximumFractionDigits: digits });

  const load = useCallback(() => {
    if (!id) return setP(null);
    adminClient().admin.driver(id).then(setP).catch((e) => { if ((e as { status?: number }).status === 404) setP(null); else setError(errorText(e, lang)); });
  }, [id, lang]);
  useEffect(() => { load(); }, [load]);

  async function setStatus(status: "approved" | "suspended") {
    if (!p) return;
    const name = p.driver.full_name ?? p.driver.phone ?? "";
    let reason: string | undefined;
    if (status === "suspended") {
      if (!window.confirm(t.drivers.confirmSuspend(name))) return;
      reason = window.prompt(x.suspendReason)?.trim() || undefined;
    }
    setBusy(true);
    try {
      if (status === "approved") {
        const how = await approveDriver(p.driver.id, () => window.confirm(t.drivers.confirmTestDriver(name)));
        setNotice(how === "test" ? t.drivers.approvedTest(name) : t.drivers.approved(name));
      } else {
        await adminClient().admin.setDriverStatus(p.driver.id, status, reason);
        setNotice(t.drivers.suspended(name));
      }
      load();
    } catch (e) {
      setNotice((e as { code?: string }).code === "documents_not_reviewed" ? t.drivers.reviewFirst(name) : t.common.error(errorText(e, lang)));
    } finally { setBusy(false); }
  }

  async function addNote() {
    if (!p || !note.trim()) return;
    setBusy(true);
    try {
      await adminClient().admin.addDriverNote(p.driver.id, note.trim());
      setNote(""); setNotice(x.noteAdded); load();
    } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }

  if (error) return <div className="banner danger">{t.common.api} : {error}</div>;
  if (p === undefined) return <p className="sub">{t.common.loading}</p>;
  if (p === null) return <><p><Link href="/drivers">← {x.back}</Link></p><div className="banner">{x.notFound}</div></>;

  const d = p.driver;
  const soon = (s: string | null) => !!s && Date.parse(s) - Date.now() < 30 * 86_400_000;
  const past = (s: string | null) => !!s && Date.parse(s) < Date.now();
  const tabs: Tab[] = ["overview", "trips", ...(p.payouts ? ["money" as const] : []), ...(p.documents ? ["documents" as const] : []), ...(d.taxi_approved || d.driver_class === "taxi_and_delivery" ? ["inspection" as const] : []), "history"];
  const who = (e: DriverEvent) => e.staff_name ?? (e.kind === "signed_up" ? "—" : x.system);
  const what = (e: DriverEvent) => {
    const det = e.detail as Record<string, string | null | undefined>;
    const label = x.events[e.kind] ?? e.kind;
    const st = t.drivers.status as Record<string, string>;
    if (e.kind === "status" && det.from && det.to) return x.labelled(label, x.fromTo(st[det.from] ?? det.from, st[det.to] ?? det.to) + (det.test_driver ? ` · ${t.drivers.testDriver}` : ""));
    if (e.kind === "tax_remitter") return x.labelled(label, x.fromTo(det.from ? x.remitters[det.from] ?? det.from : x.marketDefault, det.to ? x.remitters[det.to] ?? det.to : x.marketDefault));
    const changes = (e.kind === "profile_updated" || e.kind === "vehicle_updated") ? e.detail.changes as Record<string, unknown> | undefined : undefined;
    if (changes) return x.labelled(label, Object.keys(changes).map((k) => x.edit.fields[k] ?? k).join(", "));
    if (det.permit_type) return x.labelled(label, det.permit_type);
    if (det.plate) return x.labelled(label, det.plate);
    return label;
  };
  const tripLink = (e: DriverEvent) => (typeof e.detail.trip_id === "string" ? <> · <Link href={`/trips?id=${e.detail.trip_id}`}>{x.openTrip}</Link></> : null);

  const rating = p.rating;
  const offers = p.offers;
  const online = p.online;

  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link href="/drivers">← {x.back}</Link></p>
      <div className="page-head">
        <div>
          <h1>{d.fleet_number != null ? <span className="pill" title={x.driverId} style={{ fontSize: "0.8em", verticalAlign: "middle" }}>#{driverNumber(d.fleet_number)}</span> : null} {d.full_name ?? d.phone ?? d.id.slice(0, 8)}</h1>
          <p className="sub">
            <span className="pill">{t.drivers.status[d.status]}</span>{" "}
            {d.test_driver ? <span className="status pending">{t.drivers.testDriver}</span> : null}{" "}
            {d.disabled_at ? <span className="status cancelled">{x.accountDisabled}</span> : null}{" "}
            {t.drivers.class[d.driver_class]} · {d.active_mode === "offline" ? x.offline : x.online(x.modes[d.active_mode] ?? d.active_mode)} · {x.since(date(d.created_at))}
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {d.status !== "approved" ? <button disabled={busy} onClick={() => setStatus("approved")}>{t.common.approve}</button> : null}
          {d.status !== "suspended" ? <button disabled={busy} className="danger" onClick={() => setStatus("suspended")}>{t.common.suspend}</button> : null}
          <AccountActions person={{ id: d.user_id, name: d.full_name ?? d.phone ?? "", disabled_at: d.disabled_at }} onDone={(msg) => { setNotice(msg); load(); }} />
        </div>
      </div>
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="kpis">
        <div className="kpi"><div className="label">{x.kpi.trips}</div><div className="value">{p.stats.completed_30d}</div><div className="hint">{x.tripsHint(p.stats.completed, p.stats.cancelled_30d)}</div></div>
        <div className="kpi"><div className="label">{x.kpi2.rating}</div>
          <div className="value">{rating?.average != null ? `${num(rating.average, 2)} ★` : x.noRating}</div>
          <div className="hint">{x.ratingHint(rating?.count ?? 0, rating?.count_30d ?? 0)}</div>
          {rating?.low ? <div className="hint"><span className="pill" style={{ background: "#fde2e1" }} title={t.ratings.lowHint}>{t.ratings.low}</span></div> : null}</div>
        <div className="kpi"><div className="label">{x.kpi2.acceptance}</div>
          <div className="value">{offers?.offered ? pct(offers.acceptance_rate) : x.noOffers}</div>
          {offers?.offered ? <div className="hint">{x.offersHint(offers.accepted, offers.declined, offers.missed)}</div> : null}</div>
        <div className={`kpi${(p.stats.cancellation_rate ?? 0) > 0.15 ? " alert" : ""}`}><div className="label">{x.kpi2.cancellation}</div>
          <div className="value">{pct(p.stats.cancellation_rate)}</div>
          <div className="hint">{x.cancelHint(p.stats.cancelled_by_rider_30d ?? 0, p.stats.cancelled_by_driver_30d ?? 0, p.stats.cancelled_by_staff_30d ?? 0)}</div></div>
        <div className="kpi"><div className="label">{x.kpi2.hours}</div>
          <div className="value">{hrs(online?.online_7d_s ?? 0)}</div>
          <div className="hint">{online?.on_shift ? <strong>{x.onShift} · </strong> : null}{x.hoursHint(hrs(online?.online_30d_s ?? 0), online?.shifts_30d ?? 0)}</div></div>
      </div>

      <div className="tabs" role="tablist">
        {tabs.map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{x.tabs[k]}</button>
        ))}
      </div>

      {tab === "overview" ? (
        <div className="two">
          <div>
            <div className="card">
              <div className="card-head"><h2>{x.profile}</h2>
                {p.can_edit && editing !== "profile" ? <button className="secondary" onClick={() => setEditing("profile")}>{x.edit.edit}</button> : null}</div>
              <DriverPhoto driverId={d.id} name={d.full_name ?? ""} url={d.photo_url} canEdit={!!p.can_edit} onDone={(msg) => { setNotice(msg); load(); }} />
              {editing === "profile" ? <ProfileEditor p={p} onDone={edited} onCancel={() => setEditing(null)} /> : (
              <dl className="kv">
                <dt>{x.driverId}</dt><dd>{d.fleet_number != null ? `#${driverNumber(d.fleet_number)}` : "—"}</dd>
                <dt>{x.contact}</dt><dd>{d.phone ?? "—"}<br />{d.email ?? ""}</dd>
                <dt>{x.language}</dt><dd>{x.languages[d.locale] ?? d.locale}</dd>
                {d.home_address ? <><dt>{x.homeAddress}</dt><dd>{d.home_address.line}{d.home_address.unit ? `, ${d.home_address.unit}` : ""}<br />{d.home_address.city} ({d.home_address.province}) {d.home_address.postal_code}</dd></> : null}
                <dt>{x.homeArea}</dt><dd>{d.home_jurisdiction ?? "—"}</dd>
                <dt>{x.driverClass}</dt><dd>{t.drivers.class[d.driver_class]}</dd>
                <dt>{x.vehicleType}</dt><dd>{x.vehicleTypes[d.vehicle_type] ?? d.vehicle_type}</dd>
                {d.vehicle_type === "car" || d.vehicle_type === "suv_van" ? <><dt>{t.settings.seats}</dt><dd>{t.settings.seatsN(d.passenger_seats ?? null)}</dd></> : null}
                <dt>{x.taxiApproved}</dt><dd>{d.taxi_approved ? x.yes : x.no}</dd>
                <dt>{x.registered}</dt><dd>{date(d.registered_at)}</dd>
                <dt>{x.conditionsChecked}</dt><dd>{date(d.conditions_verified_at)}</dd>
                {d.struck_off_at ? <><dt>{x.struckOff}</dt><dd>{date(d.struck_off_at)}</dd></> : null}
                <dt>{x.lastSeen}</dt><dd>{dateTime(d.last_seen_at)}</dd>
                <dt>{x.firstTrip}</dt><dd>{date(p.stats.first_trip_at)}</dd>
                <dt>{x.lastTrip}</dt><dd>{date(p.stats.last_trip_at)}</dd>
                <dt>{x.licence}</dt><dd>{d.licence_file_number ?? x.none}</dd>
                <dt>{x.gst}</dt><dd>{d.gst_hst_number ?? x.none}</dd>
                <dt>{x.qst}</dt><dd>{d.qst_number ?? x.none}</dd>
                <dt>{x.taxRemitter}</dt><dd>{d.tax_remitter ? x.remitters[d.tax_remitter] ?? d.tax_remitter : x.marketDefault}</dd>
              </dl>
              )}
            </div>
            <div className="card">
              <div className="card-head"><h2>{x.ratings}</h2></div>
              {rating && rating.count > 0 ? (
                <>
                  <div className="row" style={{ gap: 14, flexWrap: "wrap", marginBottom: 10 }}>
                    {[5, 4, 3, 2, 1].map((n) => <span key={n} className="pill">{x.stars(n)} · {rating.by_stars[String(n)] ?? 0}</span>)}
                  </div>
                  {rating.comments.length ? (
                    <table><tbody>
                      {rating.comments.map((c) => (
                        <tr key={c.trip_id}><td style={{ whiteSpace: "nowrap" }}>{x.stars(c.stars)}</td><td><ReasonPills reasons={c.reasons} />{c.comment}</td><td className="sub">{date(c.created_at)}</td></tr>
                      ))}
                    </tbody></table>
                  ) : <p className="sub" style={{ margin: 0 }}>{x.noComments}</p>}
                </>
              ) : <p className="sub" style={{ margin: 0 }}>{x.noRatings}</p>}
            </div>
          </div>
          <div>
            <div className="card">
              <div className="card-head"><h2>{x.car}</h2>
                {p.can_edit && editing !== "car" ? <button className="secondary" onClick={() => setEditing("car")}>{p.vehicle ? x.edit.edit : x.edit.addCar}</button> : null}</div>
              {editing === "car" ? <VehicleEditor driverId={d.id} vehicle={p.vehicle} onDone={edited} onCancel={() => setEditing(null)} /> : p.vehicle ? (
                <dl className="kv" style={{ gridTemplateColumns: "minmax(120px, 45%) 1fr" }}>
                  <dt>{x.car}</dt><dd>{p.vehicle.make} {p.vehicle.model} {p.vehicle.model_year}</dd>
                  <dt>{x.plate}</dt><dd>{p.vehicle.plate}</dd>
                  <dt>{x.edit.colour}</dt><dd>{p.vehicle.colour ?? "—"}</dd>
                  <dt>{x.vin}</dt><dd>{p.vehicle.vin}</dd>
                  <dt>{x.carDetails.category}</dt><dd>{x.categories[p.vehicle.category] ?? p.vehicle.category}</dd>
                  <dt>{x.carDetails.engine}</dt><dd>{x.engines[p.vehicle.engine_type] ?? p.vehicle.engine_type}{p.vehicle.low_emission ? ` · ${x.carDetails.lowEmission}` : ""}</dd>
                  <dt>{x.carDetails.taximeter}</dt><dd>{p.vehicle.has_taximeter ? x.yes : x.no}</dd>
                  <dt>{x.carDetails.domelight}</dt><dd>{p.vehicle.has_domelight ? x.yes : x.no}</dd>
                  <dt>{x.carDetails.odometer}</dt><dd>{p.vehicle.odometer_km != null ? x.km(num(p.vehicle.odometer_km)) : "—"}</dd>
                  <dt>{x.owner}</dt><dd>{p.vehicle.owner_name}</dd>
                  <dt>{x.carDetails.ownerContact}</dt><dd>{p.vehicle.owner_contact ?? "—"}</dd>
                  <dt>{x.carDetails.ownerId}</dt><dd>{p.vehicle.owner_identifier ?? "—"}</dd>
                  <dt>{x.carDetails.registrationNo}</dt><dd>{p.vehicle.registration_record_number ?? "—"}</dd>
                  <dt>{x.docCols.status}</dt><dd>{t.quebec.vehicleStatus[p.vehicle.status]}</dd>
                  <dt>{x.carDetails.registeredAt}</dt><dd>{date(p.vehicle.registered_at)}</dd>
                  <dt>{x.carDetails.verifiedAt}</dt><dd>{date(p.vehicle.conditions_verified_at)}</dd>
                </dl>
              ) : <p className="sub" style={{ margin: 0 }}>{x.noCar}</p>}
            </div>
            <div className="card">
              <div className="card-head"><h2>{x.notes}</h2></div>
              <p className="sub" style={{ marginTop: 0 }}>{x.notesHint}</p>
              <textarea aria-label={x.notes} rows={3} maxLength={2000} value={note} placeholder={x.notePlaceholder} onChange={(e) => setNote(e.target.value)} style={{ width: "100%", boxSizing: "border-box" }} />
              <p style={{ margin: "8px 0 12px" }}><button disabled={busy || !note.trim()} onClick={addNote}>{x.addNote}</button></p>
              {(p.notes ?? []).length ? (p.notes ?? []).map((n) => (
                <div key={n.id} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
                  <div style={{ whiteSpace: "pre-wrap" }}>{n.note}</div>
                  <div className="sub">{dateTime(n.created_at)} · {x.by(who(n))}</div>
                </div>
              )) : <p className="sub" style={{ margin: 0 }}>{x.noNotes}</p>}
            </div>
          </div>
        </div>
      ) : null}

      {tab === "trips" ? (
        <div className="card">
          <div className="card-head"><h2>{x.recentTrips((p.trips ?? []).length)}</h2><Link href={`/trips?driver=${d.id}`}>{x.theirTrips}</Link></div>
          <p className="sub" style={{ marginTop: 0 }}>{x.tripTotals(p.stats.taxi_completed ?? 0, p.stats.parcel_completed ?? 0, num((p.stats.distance_30d_m ?? 0) / 1000, 1))}</p>
          <table>
            <thead><tr><th>{x.tripCols.date}</th><th>{x.tripCols.service}</th><th>{x.tripCols.route}</th><th>{x.tripCols.rider}</th><th>{x.tripCols.status}</th>
              <th>{x.tripCols.amount}</th><th>{x.tripCols.fee}</th><th>{x.tripCols.tip}</th><th>{x.tripCols.stars}</th></tr></thead>
            <tbody>
              {(p.trips ?? []).map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/trips?id=${r.id}`}>{dateTime(r.requested_at)}</Link></td>
                  <td><span className={`pill ${r.service_type}`}>{x.services[r.service_type]}</span></td>
                  <td>{r.pickup_address ?? "—"}<br /><span className="sub">→ {r.dropoff_address ?? "—"}</span></td>
                  <td>{r.rider_name ?? "—"}</td>
                  <td><span className={`status ${r.status}`}>{t.trips.status[r.status] ?? r.status}</span>
                    {r.cancelled_by ? <><br /><span className="sub">{x.cancelledBy[r.cancelled_by]}{r.cancel_reason ? ` · ${t.cancel.reasons[r.cancel_reason] ?? r.cancel_reason}` : ""}</span></> : null}</td>
                  <td>{r.status === "completed" ? $(r.amount_cents) : "—"}</td>
                  <td>{r.status === "completed" && p.payouts ? $(r.fee_cents) : "—"}</td>
                  <td>{r.tip_cents ? $(r.tip_cents) : "—"}</td>
                  <td>{r.stars ? x.stars(r.stars) : "—"}</td>
                </tr>
              ))}
              {(p.trips ?? []).length === 0 ? <tr><td colSpan={9}>{x.noTrips}</td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "trips" && offers?.recent_missed ? (
        <div className="card">
          <div className="card-head"><h2>{x.missed.title}</h2></div>
          <p className="sub" style={{ marginTop: 0 }}>{x.missed.hint}</p>
          <table>
            <thead><tr><th>{x.tripCols.date}</th><th>{x.tripCols.service}</th><th>{x.tripCols.route}</th><th>{x.missed.answer}</th><th>{x.missed.estimate}</th></tr></thead>
            <tbody>
              {offers.recent_missed.map((o) => (
                <tr key={o.trip_id}>
                  <td><Link href={`/trips?id=${o.trip_id}`}>{dateTime(o.offered_at)}</Link></td>
                  <td><span className={`pill ${o.service_type}`}>{x.services[o.service_type]}</span></td>
                  <td>{o.pickup_address ?? "—"}<br /><span className="sub">→ {o.dropoff_address ?? "—"}</span></td>
                  <td>{o.result === "timeout" ? x.missed.timeout : x.missed.declined}</td>
                  <td>{$(o.estimate_cents)}</td>
                </tr>
              ))}
              {offers.recent_missed.length === 0 ? <tr><td colSpan={5}>{x.missed.none}</td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "trips" && p.cancellations ? <Cancellations c={p.cancellations} /> : null}

      {tab === "money" && p.payouts ? (
        <>
          <div className="kpis">
            <div className="kpi"><div className="label">{x.kpi.charged}</div><div className="value">{$(p.stats.charged_30d_cents)}</div></div>
            <div className="kpi"><div className="label">{x.kpi.fee}</div><div className="value">{$(p.stats.fee_30d_cents)}</div></div>
            <div className="kpi"><div className="label">{x.kpi.paid}</div><div className="value">{$(p.payouts.paid_30d_cents)}</div>
              <div className="hint">{x.labelled(x.paidAll, $(p.payouts.paid_all_cents ?? 0))}</div>
              {p.payouts.failed ? <div className="hint" style={{ color: "var(--danger)" }}>{x.failedPayouts(p.payouts.failed)}</div> : null}</div>
            <div className={`kpi${p.payouts.held_cents ? " alert" : ""}`}><div className="label">{x.kpi.held}</div><div className="value">{$(p.payouts.held_cents)}</div></div>
          </div>
          <div className="two">
            <div className="card">
              <div className="card-head"><h2>{x.earnings}</h2></div>
              <table>
                <thead><tr><th>{x.earningsCols.month}</th><th>{x.earningsCols.trips}</th><th>{x.earningsCols.earned}</th><th>{x.earningsCols.tips}</th><th>{x.earningsCols.tax}</th><th>{x.earningsCols.fee}</th></tr></thead>
                <tbody>
                  {(p.earnings ?? []).map((m) => (
                    <tr key={m.month}>
                      <td>{new Date(`${m.month}-15T12:00:00`).toLocaleDateString(tag(lang), { month: "long", year: "numeric" })}</td>
                      <td>{m.trips}</td><td><strong>{$(m.earned_cents)}</strong></td><td>{$(m.tips_cents)}</td><td>{$(m.tax_cents)}</td><td>{$(m.fee_cents)}</td>
                    </tr>
                  ))}
                  {(p.earnings ?? []).length === 0 ? <tr><td colSpan={6}>{x.noEarnings}</td></tr> : null}
                </tbody>
              </table>
            </div>
            <div className="card">
              <div className="card-head"><h2>{x.payoutAccount}</h2></div>
              {(p.payout_accounts?.length ? p.payout_accounts : p.payout_account ? [{ ...p.payout_account, stripe_account: "taxi" as const }] : []).map((a, _i, all) => (
                <div key={a.stripe_account}>
                  {/* Rides and deliveries may be paid from two separate Stripe accounts: one payout account each. */}
                  {all.length > 1 || a.stripe_account === "parcel" ? <strong>{x.payoutAccountFor[a.stripe_account]}</strong> : null}
                  <p style={{ marginTop: 0 }}><span className={`status ${a.payouts_enabled && a.transfers_active ? "in_progress" : "requested"}`}>
                    {a.payouts_enabled && a.transfers_active ? x.payoutReady : x.payoutNotReady}</span></p>
                  {a.requirements_due.length ? <p className="sub">{x.requirements(a.requirements_due.join(", "))}</p> : null}
                </div>
              ))}
              {!p.payout_account && !p.payout_accounts?.length ? <p className="sub" style={{ margin: 0 }}>{x.noPayoutAccount}</p> : null}
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h2>{x.transfers}</h2><Link href="/payouts">{t.payouts.title}</Link></div>
            <table>
              <thead><tr><th>{x.transferCols.date}</th><th>{x.transferCols.kind}</th><th>{x.transferCols.amount}</th><th>{x.transferCols.status}</th><th>{x.transferCols.sent}</th><th>{x.transferCols.trip}</th></tr></thead>
              <tbody>
                {(p.transfers ?? []).map((r) => (
                  <tr key={r.id}>
                    <td>{dateTime(r.created_at)}</td><td>{x.transferKind[r.kind] ?? r.kind}</td><td>{$(r.amount_cents)}</td>
                    <td><span className={`status ${r.status === "sent" ? "in_progress" : r.status === "held" ? "requested" : "cancelled"}`}>{x.transferStatus[r.status]}</span></td>
                    <td>{date(r.sent_at)}</td><td><Link href={`/trips?id=${r.trip_id}`}>{x.openTrip}</Link></td>
                  </tr>
                ))}
                {(p.transfers ?? []).length === 0 ? <tr><td colSpan={6}>{x.noTransfers}</td></tr> : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {tab === "documents" && p.documents ? (
        <div className="card">
          <div className="card-head"><h2>{x.documents}</h2>
            {p.documents.some((doc) => doc.status === "pending") ? <Link href="/permits">{x.reviewDocs}</Link> : null}</div>
          <table>
            <thead><tr><th>{x.docCols.document}</th><th>{x.docCols.area}</th><th>{x.docCols.status}</th><th>{x.issued}</th><th>{x.docCols.expiry}</th><th>{x.docCols.sent}</th><th>{x.reviewedBy}</th></tr></thead>
            <tbody>
              {p.documents.map((doc) => (
                <tr key={doc.id}>
                  <td>{doc.permit_type}{doc.review_note ? <><br /><span className="sub">{doc.review_note}</span></> : null}</td>
                  <td>{doc.jurisdiction_code}</td>
                  <td><span className={`status ${doc.status === "verified" ? "in_progress" : doc.status === "pending" ? "requested" : "cancelled"}`}>{x.docStatus[doc.status] ?? doc.status}</span></td>
                  <td>{doc.issued_at ?? "—"}</td>
                  <td>{doc.expires_at ?? "—"}
                    {doc.status === "verified" && past(doc.expires_at) ? <><br /><span className="sub" style={{ color: "var(--danger)" }}>{x.expired}</span></>
                      : doc.status === "verified" && soon(doc.expires_at) ? <><br /><span className="sub" style={{ color: "#B45309" }}>{x.expiresSoon}</span></> : null}</td>
                  <td>{date(doc.created_at)}</td>
                  <td>{doc.reviewed_at ? <>{doc.reviewed_by ?? "—"}<br /><span className="sub">{date(doc.reviewed_at)}</span></> : "—"}</td>
                </tr>
              ))}
              {p.documents.length === 0 ? <tr><td colSpan={7}>{x.noDocs}</td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "inspection" ? <DriverInspectionsCard driverId={d.id} /> : null}

      {tab === "history" ? (
        <>
          <div className="card">
            <div className="card-head"><h2>{x.statusHistory}</h2></div>
            <table>
              <thead><tr><th>{x.auditCols.when}</th><th>{x.auditCols.what}</th><th>{x.auditCols.who}</th><th>{x.auditCols.note}</th></tr></thead>
              <tbody>
                {(p.status_history ?? []).map((e) => (
                  <tr key={e.id}><td>{dateTime(e.created_at)}</td><td>{what(e)}</td><td>{who(e)}</td><td>{e.note ?? ""}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card">
            <div className="card-head"><h2>{x.audit}</h2></div>
            <table>
              <thead><tr><th>{x.auditCols.when}</th><th>{x.auditCols.what}</th><th>{x.auditCols.who}</th><th>{x.auditCols.note}</th></tr></thead>
              <tbody>
                {(p.audit ?? []).map((e) => (
                  <tr key={e.id}><td>{dateTime(e.created_at)}</td><td>{what(e)}{tripLink(e)}</td><td>{who(e)}</td><td style={{ whiteSpace: "pre-wrap" }}>{e.note ?? ""}</td></tr>
                ))}
                {(p.audit ?? []).length === 0 ? <tr><td colSpan={4}>{x.noAudit}</td></tr> : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {!p.documents && tab === "overview" ? <p className="sub">{x.docsHidden}</p> : null}
      {!p.payouts && tab === "overview" ? <p className="sub">{x.moneyHidden}</p> : null}
    </>
  );
}

export default function DriverPage() {
  return <Suspense><DriverProfile /></Suspense>;
}

/** Cancels by reason (this driver's own, and riders' on their trips) and the latest ones, to spot patterns. */
function Cancellations({ c }: { c: NonNullable<AdminDriverProfile["cancellations"]> }) {
  const { lang, t } = useLang();
  const x = t.cancel;
  const when = (v: string) => new Date(v).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" });
  const counts = (title: string, m: Record<string, number>) => {
    const rows = Object.entries(m).sort((a, b) => b[1] - a[1]);
    return (
      <div style={{ flex: "1 1 220px" }}>
        <h3>{title}</h3>
        {rows.length ? (
          <table><tbody>{rows.map(([k, n]) => <tr key={k}><td>{x.reasons[k] ?? k}</td><td style={{ textAlign: "right" }}><strong>{x.count(n)}</strong></td></tr>)}</tbody></table>
        ) : <p className="sub">{x.none}</p>}
      </div>
    );
  };
  return (
    <div className="card">
      <h2>{x.title}</h2>
      <p className="sub" style={{ marginTop: 0 }}>{x.patternHint}</p>
      <div className="row" style={{ gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
        {counts(x.byDriver30, c.by_driver_30d)}
        {counts(x.byRider30, c.by_rider_30d)}
        {counts(x.byDriverAll, c.by_driver_all)}
      </div>
      {c.recent.length ? (
        <>
          <h3>{x.recent}</h3>
          <table>
            <thead><tr><th>{x.cols.date}</th><th>{x.cols.who}</th><th>{x.cols.reason}</th><th>{x.cols.note}</th><th>{x.cols.outcome}</th><th>{x.cols.trip}</th></tr></thead>
            <tbody>
              {c.recent.map((r, i) => (
                <tr key={i}>
                  <td>{when(r.created_at)}</td><td>{x.who[r.cancelled_by]}</td><td>{x.reasons[r.reason] ?? r.reason}</td>
                  <td>{r.note ?? "—"}</td><td>{x.outcome[r.outcome]}</td>
                  <td>{r.trip_id ? <Link href={`/trips?id=${r.trip_id}`}><code>{r.trip_id.slice(0, 8)}</code></Link> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}
