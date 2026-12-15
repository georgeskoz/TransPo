"use client";
import "leaflet/dist/leaflet.css";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as LMap, LayerGroup } from "leaflet";
import { driverNumber, errorText, type AdminLive } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

/** Map tiles. OpenStreetMap by default (light use only); set NEXT_PUBLIC_MAP_TILES to a paid provider for daily dispatch. */
const TILES = process.env.NEXT_PUBLIC_MAP_TILES ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILES_CREDIT = process.env.NEXT_PUBLIC_MAP_TILES_CREDIT ?? "&copy; OpenStreetMap";
/** Gatineau / Ottawa. */
const CENTER: [number, number] = [45.455, -75.70];
const COLOR = { free: "#10B981", busy: "#1D4ED8", stale: "#94A3B8", searching: "#F59E0B", trip: "#0C162F" };

type Pick = { kind: "driver" | "trip"; id: string } | null;

/** Drivers online and open trips on a map, refreshed every 5 seconds. Reads only: dispatch stays automatic. */
export default function LivePage() {
  const { lang, t } = useLang();
  const x = t.live;
  const [live, setLive] = useState<AdminLive>();
  const [error, setError] = useState<string>();
  const [pick, setPick] = useState<Pick>(null);
  const box = useRef<HTMLDivElement>(null);
  const fitted = useRef(false);
  const map = useRef<{ L: typeof import("leaflet"); map: LMap; layer: LayerGroup }>(null);

  // Poll the API.
  useEffect(() => {
    let stop = false;
    const load = () => adminClient().admin.live().then((r) => { if (!stop) { setLive(r); setError(undefined); } }).catch((e) => !stop && setError(errorText(e, lang)));
    void load();
    const id = setInterval(load, 5_000);
    return () => { stop = true; clearInterval(id); };
  }, [lang]);

  // Create the map once (Leaflet needs the browser).
  useEffect(() => {
    let gone = false;
    void import("leaflet").then((L) => {
      if (gone || !box.current || map.current) return;
      const m = L.map(box.current, { zoomControl: true, attributionControl: true }).setView(CENTER, 12);
      L.tileLayer(TILES, { maxZoom: 19, attribution: TILES_CREDIT }).addTo(m);
      map.current = { L, map: m, layer: L.layerGroup().addTo(m) };
      setLive((v) => (v ? { ...v } : v)); // draw what we already have
    });
    return () => { gone = true; map.current?.map.remove(); map.current = null; };
  }, []);

  const driverName = useMemo(() => new Map((live?.drivers ?? []).map((d) => [d.id, `${d.fleet_number != null ? `#${driverNumber(d.fleet_number)} ` : ""}${d.full_name ?? d.phone ?? d.id.slice(0, 8)}`])), [live]);
  const minutes = (s: string) => Math.max(0, Math.round((Date.now() - Date.parse(s)) / 60_000));
  const time = (s: string) => new Date(s).toLocaleTimeString(tag(lang), { hour: "2-digit", minute: "2-digit" });

  // Draw markers on every update.
  useEffect(() => {
    const m = map.current;
    if (!m || !live) return;
    const { L, layer } = m;
    if (!fitted.current) {
      const pts = [...live.drivers.filter((d) => d.lat != null && d.lng != null).map((d) => [d.lat!, d.lng!] as [number, number]), ...live.trips.map((tr) => [tr.pickup.lat, tr.pickup.lng] as [number, number])];
      if (pts.length > 1) m.map.fitBounds(pts, { padding: [40, 40], maxZoom: 14 });
      fitted.current = true;
    }
    layer.clearLayers();
    for (const tr of live.trips) {
      const searching = tr.status === "requested";
      const on = pick?.kind === "trip" && pick.id === tr.id;
      L.circleMarker([tr.pickup.lat, tr.pickup.lng], { radius: searching ? 9 : 6, color: "#fff", weight: 2, fillColor: searching ? COLOR.searching : COLOR.trip, fillOpacity: 1 })
        .bindTooltip(`${t.trips.status[tr.status] ?? tr.status} · ${tr.pickup_address ?? ""}`).on("click", () => setPick({ kind: "trip", id: tr.id })).addTo(layer);
      if (on) {
        L.polyline([[tr.pickup.lat, tr.pickup.lng], [tr.dropoff.lat, tr.dropoff.lng]], { color: COLOR.trip, weight: 3, dashArray: "6 6" }).addTo(layer);
        L.circleMarker([tr.dropoff.lat, tr.dropoff.lng], { radius: 6, color: COLOR.trip, weight: 3, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(x.dropoff).addTo(layer);
      }
    }
    for (const d of live.drivers) {
      if (d.lat == null || d.lng == null) continue;
      const fill = d.stale ? COLOR.stale : d.busy ? COLOR.busy : COLOR.free;
      const on = pick?.kind === "driver" && pick.id === d.id;
      L.circleMarker([d.lat, d.lng], { radius: on ? 11 : 8, color: on ? "#0C162F" : "#fff", weight: on ? 3 : 2, fillColor: fill, fillOpacity: 1 })
        .bindTooltip(`${driverName.get(d.id)} · ${d.stale ? x.noSignal : d.busy ? x.busy : x.free}`).on("click", () => setPick({ kind: "driver", id: d.id })).addTo(layer);
    }
  }, [live, pick, driverName, t, x]);

  // Pan to what was picked in the lists.
  useEffect(() => {
    const m = map.current?.map;
    if (!m || !pick || !live) return;
    const at = pick.kind === "driver" ? live.drivers.find((d) => d.id === pick.id) : live.trips.find((tr) => tr.id === pick.id)?.pickup;
    if (at && at.lat != null && at.lng != null) m.panTo([at.lat, at.lng], { animate: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick]);

  const trips = [...(live?.trips ?? [])].sort((a, b) => Number(b.status === "requested") - Number(a.status === "requested") || a.requested_at.localeCompare(b.requested_at));
  const drivers = [...(live?.drivers ?? [])].sort((a, b) => Number(a.stale) - Number(b.stale) || Number(a.busy) - Number(b.busy));
  const picked = pick?.kind === "trip" ? live?.trips.find((tr) => tr.id === pick.id) : undefined;
  const pickedDriver = pick?.kind === "driver" ? live?.drivers.find((d) => d.id === pick.id) : undefined;

  return (
    <>
      <div className="page-head">
        <div><h1>{x.title}</h1><p className="sub">{x.intro}</p></div>
        {live ? <span className="sub">{x.updated(time(live.at))}</span> : null}
      </div>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      <div className="live">
        <div className="card live-map">
          <div ref={box} className="map" />
          <div className="legend">
            {(["free", "busy", "stale", "searching", "trip"] as const).map((k) => <span key={k}><i style={{ background: COLOR[k] }} /> {x.legend[k]}</span>)}
          </div>
          {picked ? (
            <div className="map-card">
              <strong>{t.trips.status[picked.status] ?? picked.status}</strong> · {picked.service_type === "taxi" ? t.common.taxi : t.common.parcelShort} · {picked.rider_name ?? "—"}<br />
              <span className="sub">{x.pickup} : {picked.pickup_address ?? "—"}<br />{x.dropoff} : {picked.dropoff_address ?? "—"}</span><br />
              <Link href={`/trips?id=${picked.id}`}>{x.openTrip}</Link>
            </div>
          ) : pickedDriver ? (
            <div className="map-card">
              <strong>{driverName.get(pickedDriver.id)}</strong> · {x.modes[pickedDriver.mode] ?? pickedDriver.mode}<br />
              <span className="sub">{pickedDriver.phone ?? ""}{pickedDriver.seen_at ? ` · ${x.seen(time(pickedDriver.seen_at))}` : ""}</span><br />
              <Link href={`/driver?id=${pickedDriver.id}`}>{x.driverPage}</Link>
            </div>
          ) : null}
        </div>
        <div className="live-side">
          <div className="card">
            <div className="card-head"><h2>{x.trips(trips.length)}</h2></div>
            <ul className="pick-list">
              {trips.map((tr) => (
                <li key={tr.id} className={pick?.id === tr.id ? "on" : undefined} onClick={() => setPick({ kind: "trip", id: tr.id })}>
                  <span className={`status ${tr.status}`}>{t.trips.status[tr.status] ?? tr.status}</span>
                  <span className="grow">{tr.pickup_address ?? "—"}<br /><span className="sub">{tr.driver_id ? driverName.get(tr.driver_id) ?? `${tr.driver_number != null ? `#${driverNumber(tr.driver_number)} ` : ""}${tr.driver_name ?? "—"}` : x.noDriver} · {x.waiting(minutes(tr.requested_at))}</span></span>
                </li>
              ))}
              {live && trips.length === 0 ? <li className="empty">{x.noTrips}</li> : null}
            </ul>
          </div>
          <div className="card">
            <div className="card-head"><h2>{x.drivers(drivers.length)}</h2></div>
            <ul className="pick-list">
              {drivers.map((d) => (
                <li key={d.id} className={pick?.id === d.id ? "on" : undefined} onClick={() => setPick({ kind: "driver", id: d.id })}>
                  <i className="dot" style={{ background: d.stale ? COLOR.stale : d.busy ? COLOR.busy : COLOR.free }} />
                  <span className="grow">{driverName.get(d.id)}<br /><span className="sub">{x.modes[d.mode] ?? d.mode} · {d.lat == null ? x.noPosition : d.stale ? x.noSignal : d.busy ? x.busy : x.free}</span></span>
                </li>
              ))}
              {live && drivers.length === 0 ? <li className="empty">{x.noDrivers}</li> : null}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}
