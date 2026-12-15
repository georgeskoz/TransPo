"use client";
import { useEffect, useState } from "react";
import { driverNumber, errorText, type AdminTripDetail, type DispatchCandidate } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

const OPEN = ["requested", "matched", "arrived"];

/** Manual dispatch for one trip: give it to a chosen driver, search again, or cancel; plus the history of these actions. */
export function DispatchCard({ trip, onChanged }: { trip: AdminTripDetail; onChanged: () => void }) {
  const { lang, t } = useLang();
  const x = t.dispatch;
  const open = OPEN.includes(trip.status);
  const [drivers, setDrivers] = useState<DispatchCandidate[]>();
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    if (!open) return;
    setDrivers(undefined); setChosen(undefined);
    adminClient().admin.dispatchCandidates(trip.id).then((r) => setDrivers(r.drivers)).catch((e) => setNotice(t.common.error(errorText(e, lang))));
  }, [trip.id, trip.status, trip.driver_id, open, lang, t]);

  const name = (d: DispatchCandidate) => `${d.fleet_number != null ? `#${driverNumber(d.fleet_number)} ` : ""}${d.full_name ?? d.phone ?? d.id.slice(0, 8)}`;
  async function run(f: () => Promise<string>) {
    setBusy(true); setNotice(undefined);
    try { setNotice(await f()); onChanged(); } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }
  const assign = () => {
    const d = drivers?.find((c) => c.id === chosen);
    if (!d || !window.confirm(`${x.confirmAssign(name(d))}\n\n${x.callFirst}`)) return;
    const reason = window.prompt(x.reasonPrompt) ?? undefined;
    void run(async () => { await adminClient().admin.assignTrip(trip.id, d.id, reason || undefined); return x.assigned(name(d)); });
  };
  const redispatch = () => {
    const reason = window.prompt(x.reasonPrompt);
    if (reason === null) return;
    void run(async () => { await adminClient().admin.redispatchTrip(trip.id, reason || undefined); return x.redispatched; });
  };
  const cancel = () => {
    const reason = window.prompt(x.cancelPrompt)?.trim();
    if (!reason) return;
    void run(async () => { await adminClient().admin.cancelTrip(trip.id, reason); return x.cancelled; });
  };
  const km = (m: number) => (m / 1000).toLocaleString(tag(lang), { maximumFractionDigits: 1 });
  const when = (s: string) => new Date(s).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" });

  if (!open && !trip.staff_actions?.length) return null;
  return (
    <div className="card dispatch">
      {open ? (
        <>
          <h2>{x.title}</h2>
          <p className="sub">{x.intro}</p>
          {notice ? <div className="banner">{notice}</div> : null}
          <div className="dispatch-actions">
            <button className="secondary" disabled={busy} onClick={redispatch}>{trip.driver_id ? x.redispatch : x.search}</button>
            <button className="danger" disabled={busy} onClick={cancel}>{x.cancel}</button>
          </div>
          <h3>{x.pick}</h3>
          <ul className="pick-list">
            {drivers?.map((d) => (
              <li key={d.id} className={[chosen === d.id ? "on" : "", d.blocked ? "blocked" : ""].join(" ").trim() || undefined}
                onClick={() => !d.blocked && setChosen(d.id)}>
                <i className="dot" style={{ background: d.blocked ? "#94A3B8" : "#10B981" }} />
                <span className="grow">{name(d)}<br />
                  <span className="sub">{d.distance_m == null ? x.noPosition : x.km(km(d.distance_m))}{d.blocked ? ` · ${errorText({ code: d.blocked }, lang)}` : ""}</span></span>
              </li>
            ))}
            {drivers && drivers.length === 0 ? <li className="empty">{x.none}</li> : null}
            {!drivers ? <li className="empty">{t.common.loading}</li> : null}
          </ul>
          <button disabled={busy || !chosen} onClick={assign} style={{ marginTop: 10 }}>{x.assign}</button>
          <p className="sub" style={{ marginTop: 8 }}>{x.callFirst}</p>
        </>
      ) : null}
      {trip.staff_actions?.length ? (
        <>
          <h3>{x.history}</h3>
          <ul className="todo">
            {trip.staff_actions.map((a, i) => (
              <li key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                <strong>{x.actions[a.action] ?? a.action}</strong>
                {a.to_driver_name ? ` ${x.toDriver(a.to_driver_name)}` : ""}{a.from_driver_name ? ` · ${x.fromDriver(a.from_driver_name)}` : ""}
                {" · "}{when(a.created_at)}{a.staff_name ? ` · ${x.by(a.staff_name)}` : ""}
                {a.reason ? <><br /><span className="sub">{a.reason}</span></> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
