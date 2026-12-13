"use client";

import { useEffect, useRef, useState } from "react";
import type { Content } from "./content";

// Quebec taxi rates (CTQ, in force since 2022-09-12), same as db/seeds/0001_ottawa_gatineau.sql. Taxes included.
const QC_TAXI = {
  day: { base: 410, km: 205, wait: 77 },
  night: { base: 470, km: 235, wait: 89 },
};
// Parcel tariff v2 (2026-12): $4.50 minimum covering the first km, then $1.00 per km; GST 5 % + QST 9.975 % on top.
const PARCEL = { base: 350, km: 100, min: 450, express: 0.3, gst: 0.05, qst: 0.09975 };

function money(cents: number, lang: "fr" | "en") {
  return new Intl.NumberFormat(lang === "fr" ? "fr-CA" : "en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
}
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? "");

/** Example meter: runs the official Quebec rate over a chosen example trip. Not a quote. */
export function MeterDemo({ t }: { t: Content }) {
  const m = t.meter;
  const [route, setRoute] = useState(0);
  const [period, setPeriod] = useState<"day" | "night">("day");
  const [km, setKm] = useState(0);
  const [running, setRunning] = useState(false);
  const total = m.routes[route][1];
  const rate = QC_TAXI[period];
  const raf = useRef<number | null>(null);

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    const tick = (now: number) => {
      // About 1.4 km per second of animation, so a trip plays in 8 to 16 seconds.
      const dt = (now - last) / 1000;
      last = now;
      setKm((prev) => Math.min(total, prev + dt * 1.4));
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); };
  }, [running, total]);
  useEffect(() => { if (km >= total) setRunning(false); }, [km, total]);

  const reset = () => { setRunning(false); setKm(0); };
  const fare = Math.round(rate.base + rate.km * km);
  const atArrival = Math.round(rate.base + rate.km * total);
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  return (
    <div className="panel meter">
      <div className="panel-head">
        <span className="chip gold">PRO TAXI</span>
        <span className="chip">{m.taxes}</span>
      </div>
      <label className="field">
        <span>{m.route}</span>
        <select value={route} onChange={(e) => { setRoute(Number(e.target.value)); reset(); }}>
          {m.routes.map(([name], i) => <option key={name} value={i}>{name}</option>)}
        </select>
      </label>
      <div className="seg" role="group" aria-label={m.rate}>
        {(["day", "night"] as const).map((p) => (
          <button key={p} type="button" aria-pressed={period === p} className={period === p ? "on" : ""} onClick={() => { setPeriod(p); reset(); }}>
            {p === "day" ? m.day : m.night}
          </button>
        ))}
      </div>
      <div className="screen" aria-live="polite">
        <p className="screen-label">{m.fare}</p>
        <p className="screen-fare">{money(fare, t.lang)}</p>
        <div className="bar"><span style={{ width: `${(km / total) * 100}%` }} /></div>
        <dl className="screen-row">
          <div><dt>{m.distance}</dt><dd>{km.toLocaleString(t.lang === "fr" ? "fr-CA" : "en-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / {total} km</dd></div>
          <div><dt>{m.atArrival}</dt><dd>{money(atArrival, t.lang)}</dd></div>
        </dl>
        <p className="screen-rate">{fill(m.rate, { base: money(rate.base, t.lang), km: money(rate.km, t.lang) })}</p>
      </div>
      <div className="row-btns">
        {running
          ? <button type="button" className="btn ghost small" onClick={() => setRunning(false)}>{m.pause}</button>
          : <button type="button" className="btn taxi small" onClick={() => { if (reduce) { setKm(total); return; } if (km >= total) setKm(0); setRunning(true); }}>{m.start}</button>}
        <button type="button" className="btn ghost small" onClick={reset}>{m.reset}</button>
      </div>
      <p className="fine">{fill(m.note, { wait: money(rate.wait, t.lang) })}</p>
    </div>
  );
}

/** Example parcel delivery at the base rate (no demand pricing), in the same style as the meter. */
export function ParcelDemo({ t }: { t: Content }) {
  const q = t.quote;
  const [route, setRoute] = useState(0);
  const [express, setExpress] = useState(false);
  const [progress, setProgress] = useState(0); // 0..1 through the stages
  const [running, setRunning] = useState(false);
  const raf = useRef<number | null>(null);
  const km = q.routes[route][1];
  const base = Math.max(PARCEL.min, PARCEL.base + PARCEL.km * km);
  const price = Math.round(base * (express ? 1 + PARCEL.express : 1));
  const gst = Math.round(price * PARCEL.gst);
  const qst = Math.round(price * PARCEL.qst);

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setProgress((p) => Math.min(1, p + dt / 9)); // plays in about 9 seconds
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); };
  }, [running]);
  useEffect(() => { if (progress >= 1) setRunning(false); }, [progress]);

  const reset = () => { setRunning(false); setProgress(0); };
  const stage = Math.min(q.stages.length - 1, Math.floor(progress * (q.stages.length - 1) + 0.0001));
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const n = (v: number) => v.toLocaleString(t.lang === "fr" ? "fr-CA" : "en-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  return (
    <div className="panel parcel">
      <div className="panel-head">
        <span className="chip green-solid">{q.chip}</span>
        <span className="chip">{q.chipNote}</span>
      </div>
      <label className="field">
        <span>{q.route}</span>
        <select value={route} onChange={(e) => { setRoute(Number(e.target.value)); reset(); }}>
          {q.routes.map(([name], i) => <option key={name} value={i}>{name}</option>)}
        </select>
      </label>
      <div className="seg green" role="group" aria-label={q.title}>
        {[false, true].map((x) => (
          <button key={String(x)} type="button" aria-pressed={express === x} className={express === x ? "on" : ""} onClick={() => setExpress(x)}>
            {x ? q.express : q.standard}
          </button>
        ))}
      </div>
      <div className="screen green" aria-live="polite">
        <p className="screen-label">{q.total}</p>
        <p className="screen-fare">{money(price + gst + qst, t.lang)}</p>
        <dl className="lines">
          <div><dt>{q.price} ({km} km)</dt><dd>{money(price, t.lang)}</dd></div>
          <div><dt>{q.taxes}</dt><dd>{money(gst + qst, t.lang)}</dd></div>
        </dl>
        <p className="screen-rate">{express ? q.expressNote : q.standardNote}</p>
      </div>
      <ol className="track" aria-label={q.start}>
        {q.stages.map((label, i) => (
          <li key={label} className={progress > 0 && i <= stage ? "done" : ""}>
            <span className="dot" aria-hidden="true" />
            <span>{label}</span>
            {i === 2 && progress > 0 && <span className="km">{n(Math.min(km, km * Math.max(0, (progress - 1 / 3) * 1.5)))} / {km} km</span>}
          </li>
        ))}
      </ol>
      <div className="row-btns">
        <button type="button" className="btn green small" onClick={() => { if (reduce) { setProgress(1); return; } if (progress >= 1) setProgress(0); setRunning(true); }} disabled={running}>{q.start}</button>
        <button type="button" className="btn ghost small" onClick={reset}>{q.reset}</button>
      </div>
      <p className="fine">{q.note}</p>
    </div>
  );
}
