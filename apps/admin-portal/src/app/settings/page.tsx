"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  money, type RatedSide, type RatingReasonText, type AdminMarket, type AdminMarkets, type AdminOperator, type AdminOperators, type ServiceType, type MarketPatch, type SettingsChange, type TariffRow, type TaxRemitterMode,
} from "@transpo/client";
import { brandErrors, tariffEditErrors, type TariffEdit } from "@transpo/pricing";
import { errorText, type StaffPaymentAccount } from "@transpo/client";
import { tag, useLang } from "../i18n";
import { adminClient } from "../api";

/**
 * Paramètres: every business setting staff can change without a developer, per market, with a log
 * of who changed what and when. Each save makes a new version: trips already booked keep the rules
 * they were priced with. Only staff with the 'admin' role can save (reviewers see the page read-only).
 */

const num = (v: string) => Number(String(v).replace(",", ".").trim());
const cents = (v: string) => Math.round(num(v) * 100);
const dollars = (c: number) => (c / 100).toFixed(2);

/** Money, percent and dates in the portal's language. */
function useFmt() {
  const { lang, t } = useLang();
  const $ = (c: number) => money(c, lang);
  const pct = (r: number) => `${(r * 100).toLocaleString(tag(lang), { maximumFractionDigits: 2 })}${lang === "en" ? "" : " "}%`;
  return { lang, t, x: t.settings, $, pct, TAX: t.settings.tax };
}

function useDescribe() {
  const { lang, x, $, pct, TAX } = useFmt();
  return (v: unknown): string => {
    if (v == null) return "—";
    if (typeof v !== "object") return String(v);
    // The reasons under 5 stars, in order.
    if (Array.isArray(v)) return v.map((r: RatingReasonText) => (lang === "en" ? r.en : r.fr)).join(" · ") || "—";
    const o = v as Record<string, unknown>;
    if ("taxi" in o && "parcel" in o) {
      const r = (y: { rate: number; flat_cents: number }) => (y.flat_cents ? `${pct(y.rate)} + ${$(y.flat_cents)}` : pct(y.rate));
      return x.describeFees(r(o.taxi as never), r(o.parcel as never));
    }
    if ("express_rate" in o) return x.describeExpress(pct(Number(o.express_rate)));
    if ("valid_hours" in o) return x.describeInspection(!!o.required, Number(o.valid_hours));
    if ("nearby_m" in o) return x.describeNearby(Number(o.nearby_m));
    if ("lead_min" in o) return x.describeScheduling(Number(o.lead_min), Number(o.min_ahead_min), Number(o.max_days));
    if ("no_show_wait_min" in o) return x.describePickupRules(Number(o.delay_warn_min), Number(o.delay_alert_min), Number(o.no_show_wait_min));
    if ("offer_timeout_sec" in o) return x.describeDispatch(Number(o.offer_timeout_sec), o.chain_enabled !== false, o.chain_radius_m == null ? null : Number(o.chain_radius_m), o.out_of_city_cents == null ? null : $(Number(o.out_of_city_cents)));
    if ("remitter" in o || "tax_remitter" in o || Object.keys(o).length === 0) {
      const m = (o.remitter ?? o.tax_remitter) as TaxRemitterMode | null | undefined;
      return m ? TAX[m].title : x.serverDefault;
    }
    if ("base_fare_cents" in o) {
      const t = o as unknown as TariffEdit;
      return x.describeTariff($(t.base_fare_cents), $(t.per_km_cents), $(t.per_min_wait_cents), $(t.min_fare_cents), t.multiplier, t.max_surge_multiplier);
    }
    return Object.entries(o).filter(([, y]) => y !== null && y !== "").map(([k, y]) => `${k}: ${String(y)}`).join(" · ");
  };
}

export default function SettingsPage() {
  const { lang, x, t } = useFmt();
  const [data, setData] = useState<AdminMarkets>();
  const [tariffs, setTariffs] = useState<TariffRow[]>();
  const [changes, setChanges] = useState<SettingsChange[]>();
  const [code, setCode] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const api = adminClient().admin;
      const [m, t, c] = await Promise.all([api.markets(), api.tariffs(), api.settingsChanges({ limit: 50 })]);
      setData(m); setTariffs(t); setChanges(c.changes);
      setCode((cur) => cur ?? m.markets[0]?.market);
    } catch (e) { setError(errorText(e, lang)); }
  }, [lang]);
  useEffect(() => { void load(); }, [load]);

  const market = data?.markets.find((m) => m.market === code);
  const done = async (msg: string) => { setNotice(msg); await load(); };
  const fail = (e: unknown) => {
    const err = e as { body?: { errors?: string[]; errors_en?: string[] }; status?: number };
    const list = lang === "en" ? err.body?.errors_en ?? err.body?.errors : err.body?.errors;
    setNotice(err.status === 403 ? x.adminOnly : t.common.error(list?.join(" ") ?? errorText(e, lang)));
  };

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">
        {x.intro}
      </p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      {data ? (
        <div className="settings-tabs">
          {data.markets.map((m) => (
            <button key={m.market} className={m.market === code ? undefined : "secondary"} onClick={() => setCode(m.market)}>
              {m.brand.name} · {m.market}
            </button>
          ))}
        </div>
      ) : <p>{t.common.loading}</p>}

      {market ? (
        <div key={`${market.market}:${market.version}`}>
          <TaxCard m={market} onSaved={done} onError={fail} />
          <FeesCard m={market} onSaved={done} onError={fail} />
          <ExpressCard m={market} onSaved={done} onError={fail} />
          <InspectionCard m={market} onSaved={done} onError={fail} />
          <RiderAlertsCard m={market} onSaved={done} onError={fail} />
          <DispatchCard m={market} onSaved={done} onError={fail} />
          <PickupRulesCard m={market} onSaved={done} onError={fail} />
          <SchedulingCard m={market} onSaved={done} onError={fail} />
          <BrandCard m={market} onSaved={done} onError={fail} />
        </div>
      ) : null}

      <OperatorsCard onSaved={done} onError={fail} />
      {tariffs ? <TariffsCard rows={tariffs} onSaved={done} onError={fail} /> : null}
      <StripeAccountsCard />
      {data ? <NewMarketCard data={data} onSaved={done} onError={fail} /> : null}
      {changes ? <HistoryCard changes={changes} /> : null}
    </>
  );
}

type CardProps = { m: AdminMarket; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void };

function Reason({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { x } = useFmt();
  return (
    <div className="field"><label>{x.reason}</label>
      <input value={value} maxLength={500} onChange={(e) => onChange(e.target.value)} placeholder={x.reasonPlaceholder} /></div>
  );
}

async function patch(m: AdminMarket, p: MarketPatch) {
  return adminClient().admin.updateMarket(m.market, p);
}

function TaxCard({ m, onSaved, onError }: CardProps) {
  const { t, x, TAX } = useFmt();
  const [choice, setChoice] = useState<TaxRemitterMode | "">(m.tax.remitter ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = choice !== (m.tax.remitter ?? "");
  const next = choice || m.tax.default_remitter;
  async function save() {
    if (!window.confirm(x.confirmTax(m.market, TAX[next].title))) return;
    setBusy(true);
    try {
      await patch(m, { tax: { remitter: choice || null }, reason: reason || undefined });
      await onSaved(x.taxSaved(m.market, TAX[next].title));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.taxTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        {x.inForce} <strong>{TAX[m.tax.in_force].title}</strong>{m.tax.remitter ? "" : x.inForceDefault}.
        {m.driver_tax_exceptions ? x.exceptions(m.driver_tax_exceptions) : x.noExceptions}
      </p>
      {(["", "driver", "agent", "platform"] as const).map((k) => (
        <label key={k || "default"} className={`choice${choice === k ? " on" : ""}`}>
          <input type="radio" name={`tax-${m.market}`} checked={choice === k} onChange={() => setChoice(k)} />
          <span>
            <strong>{k ? TAX[k].title : x.defaultChoice(TAX[m.tax.default_remitter].title.charAt(0).toLowerCase() + TAX[m.tax.default_remitter].title.slice(1))}</strong>
            {k ? TAX[k].text : x.defaultText}
          </span>
        </label>
      ))}
      <p className="sub" style={{ margin: "8px 0 12px" }}>
        {x.taxNote}
      </p>
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy}>{t.common.save}</button><button className="secondary" onClick={() => setChoice(m.tax.remitter ?? "")}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

function FeesCard({ m, onSaved, onError }: CardProps) {
  const { t, x, $ } = useFmt();
  const init = {
    taxiRate: String(m.platform_fee.taxi.rate * 100), taxiFlat: dollars(m.platform_fee.taxi.flat_cents),
    parcelRate: String(m.platform_fee.parcel.rate * 100), parcelFlat: dollars(m.platform_fee.parcel.flat_cents),
  };
  const [f, setF] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const fees = {
    taxi: { rate: num(f.taxiRate) / 100, flat_cents: cents(f.taxiFlat) },
    parcel: { rate: num(f.parcelRate) / 100, flat_cents: cents(f.parcelFlat) },
  };
  const errors = [
    ...[[t.common.taxi, fees.taxi], [t.common.parcel, fees.parcel]].flatMap(([label, r]) => {
      const y = r as { rate: number; flat_cents: number };
      const out: string[] = [];
      if (!Number.isFinite(y.rate) || y.rate < 0 || y.rate > 0.5) out.push(x.feeRange(label as string));
      if (!Number.isInteger(y.flat_cents) || y.flat_cents < 0 || y.flat_cents > 10_000) out.push(x.flatRange(label as string));
      return out;
    }),
  ];
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const field = (k: keyof typeof f, label: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={`${m.market}-${k}`}>{label}</label>
      <input id={`${m.market}-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>
  );
  const example = (r: { rate: number; flat_cents: number }) => Math.min(Math.round(2000 * r.rate) + r.flat_cents, 2000);
  async function save() {
    setBusy(true);
    try {
      await patch(m, { platform_fee: fees, reason: reason || undefined });
      await onSaved(x.feesSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.feesTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.feesIntro(m.version)}</p>
      {m.platform_fee.placeholder ? <div className="banner danger">{x.placeholder}</div> : null}
      <div className="row">{field("taxiRate", x.taxiRate)}{field("taxiFlat", x.taxiFlat)}</div>
      <div className="row">{field("parcelRate", x.parcelRate)}{field("parcelFlat", x.parcelFlat)}</div>
      {errors.length ? errors.map((e) => <p key={e} className="err">{e}</p>) : (
        <p className="sub" style={{ margin: "0 0 12px" }}>{x.example($(example(fees.taxi)), $(example(fees.parcel)))}</p>
      )}
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>{t.common.save}</button><button className="secondary" onClick={() => setF(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

function ExpressCard({ m, onSaved, onError }: CardProps) {
  const { t, x, $ } = useFmt();
  const init = String(Math.round((m.parcel?.express_rate ?? 0.3) * 10_000) / 100);
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const rate = num(v) / 100;
  const ok = Number.isFinite(rate) && rate >= 0 && rate <= 1;
  async function save() {
    setBusy(true);
    try {
      await patch(m, { parcel: { express_rate: rate }, reason: reason || undefined });
      await onSaved(x.expressSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.expressTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.expressIntro}</p>
      <div className="field"><label htmlFor={`${m.market}-express`}>{x.expressRate}</label>
        <input id={`${m.market}-express`} inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} /></div>
      {ok ? <p className="sub" style={{ margin: "0 0 12px" }}>{x.expressExample($(Math.round(2000 * rate)))}</p> : <p className="err">{x.expressRange}</p>}
      {v !== init ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !ok}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

function InspectionCard({ m, onSaved, onError }: CardProps) {
  const { t, x } = useFmt();
  const init = { required: m.inspection?.required ?? false, hours: String(m.inspection?.valid_hours ?? 24) };
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const hours = Number(v.hours);
  const ok = Number.isInteger(hours) && hours >= 1 && hours <= 72;
  async function save() {
    setBusy(true);
    try {
      await patch(m, { inspection: { required: v.required, valid_hours: hours }, reason: reason || undefined });
      await onSaved(x.inspSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.inspTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.inspIntro}</p>
      <label className="row" style={{ gap: 8, marginBottom: 12 }}>
        <input type="checkbox" checked={v.required} onChange={(e) => setV({ ...v, required: e.target.checked })} /> {x.inspRequired}
      </label>
      <div className="field"><label htmlFor={`${m.market}-insp-hours`}>{x.inspHours}</label>
        <input id={`${m.market}-insp-hours`} inputMode="numeric" value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} /></div>
      {ok ? null : <p className="err">{x.inspRange}</p>}
      {JSON.stringify(v) !== JSON.stringify(init) ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !ok}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

/** Same limits as the API (apps/api/src/push.ts NEARBY_MIN_M / NEARBY_MAX_M). */
const NEARBY_MIN_M = 100, NEARBY_MAX_M = 1500, NEARBY_DEFAULT_M = 400;

function RiderAlertsCard({ m, onSaved, onError }: CardProps) {
  const { t, x } = useFmt();
  const init = String(m.rider_alerts?.nearby_m ?? NEARBY_DEFAULT_M);
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const metres = Number(v);
  const ok = Number.isInteger(metres) && metres >= NEARBY_MIN_M && metres <= NEARBY_MAX_M;
  async function save() {
    setBusy(true);
    try {
      await patch(m, { rider_alerts: { nearby_m: metres }, reason: reason || undefined });
      await onSaved(x.nearbySaved(m.market, metres));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.nearbyTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.nearbyIntro}</p>
      <div className="field"><label htmlFor={`${m.market}-nearby-m`}>{x.nearbyM}</label>
        <input id={`${m.market}-nearby-m`} inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} /></div>
      {ok ? null : <p className="err">{x.nearbyRange(NEARBY_MIN_M, NEARBY_MAX_M)}</p>}
      {v !== init ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !ok}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

/** Same limits and defaults as the API (packages/dispatch/src/types.ts). */
const OFFER_TIMEOUT_MIN = 10, OFFER_TIMEOUT_MAX = 60, CHAIN_RADIUS_MIN = 200, CHAIN_RADIUS_MAX = 50_000, OUT_OF_CITY_MAX_CENTS = 10_000;
const SEARCH_KM_MIN = 1, SEARCH_KM_MAX = 50;
const DISPATCH_DEFAULTS = { offer_timeout_sec: 40, chain_enabled: true, chain_radius_m: null as number | null, out_of_city_cents: null as number | null, search_radius_m: null as number | null, fleet_broadcast: true };

function DispatchCard({ m, onSaved, onError }: CardProps) {
  const { t, x, $ } = useFmt();
  const cur = { ...DISPATCH_DEFAULTS, ...m.dispatch };
  const init = {
    sec: String(cur.offer_timeout_sec), chain: cur.chain_enabled,
    searchKm: cur.search_radius_m == null ? "" : String(cur.search_radius_m / 1000), fleet: cur.fleet_broadcast !== false,
    radius: cur.chain_radius_m == null ? "" : String(cur.chain_radius_m),
    outOfCity: cur.out_of_city_cents == null ? "" : (cur.out_of_city_cents / 100).toFixed(2),
  };
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const sec = Number(v.sec);
  // Empty = no limit / no charge.
  const radius = v.radius.trim() === "" ? null : Number(v.radius);
  const searchKm = v.searchKm.trim() === "" ? null : Number(v.searchKm.replace(",", "."));
  const searchOk = searchKm == null || (Number.isFinite(searchKm) && searchKm >= SEARCH_KM_MIN && searchKm <= SEARCH_KM_MAX);
  const outCents = v.outOfCity.trim() === "" ? null : Math.round(Number(v.outOfCity.replace(",", ".")) * 100);
  const secOk = Number.isInteger(sec) && sec >= OFFER_TIMEOUT_MIN && sec <= OFFER_TIMEOUT_MAX;
  const radiusOk = radius == null || (Number.isInteger(radius) && radius >= CHAIN_RADIUS_MIN && radius <= CHAIN_RADIUS_MAX);
  const outOk = outCents == null || (Number.isFinite(outCents) && outCents >= 0 && outCents <= OUT_OF_CITY_MAX_CENTS);
  async function save() {
    setBusy(true);
    try {
      await patch(m, { dispatch: {
        offer_timeout_sec: sec, chain_enabled: v.chain, chain_radius_m: radius, out_of_city_cents: outCents || null,
        search_radius_m: searchKm == null ? null : Math.round(searchKm * 1000), fleet_broadcast: v.fleet,
      }, reason: reason || undefined });
      await onSaved(x.dispatchSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.dispatchTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.dispatchIntro}</p>
      <div className="field"><label htmlFor={`${m.market}-offer-sec`}>{x.dispatchTimeout}</label>
        <input id={`${m.market}-offer-sec`} inputMode="numeric" value={v.sec} onChange={(e) => setV({ ...v, sec: e.target.value })} /></div>
      {secOk ? null : <p className="err">{x.dispatchTimeoutRange(OFFER_TIMEOUT_MIN, OFFER_TIMEOUT_MAX)}</p>}
      <div className="field"><label htmlFor={`${m.market}-search-km`}>{x.dispatchSearch}</label>
        <input id={`${m.market}-search-km`} inputMode="decimal" value={v.searchKm} placeholder="5" onChange={(e) => setV({ ...v, searchKm: e.target.value })} /></div>
      {searchOk ? null : <p className="err">{x.dispatchSearchRange(SEARCH_KM_MIN, SEARCH_KM_MAX)}</p>}
      <label className="row" style={{ gap: 8, marginBottom: 12, flexWrap: "nowrap", alignItems: "flex-start" }}>
        <input type="checkbox" checked={v.fleet} onChange={(e) => setV({ ...v, fleet: e.target.checked })} /> <span>{x.dispatchFleet}</span>
      </label>
      <label className="row" style={{ gap: 8, marginBottom: 12, flexWrap: "nowrap", alignItems: "flex-start" }}>
        <input type="checkbox" checked={v.chain} onChange={(e) => setV({ ...v, chain: e.target.checked })} /> <span>{x.dispatchChain}</span>
      </label>
      {v.chain ? (
        <>
          <div className="field"><label htmlFor={`${m.market}-chain-m`}>{x.dispatchRadius}</label>
            <input id={`${m.market}-chain-m`} inputMode="numeric" value={v.radius} placeholder={x.noLimit} onChange={(e) => setV({ ...v, radius: e.target.value })} /></div>
          {radiusOk ? null : <p className="err">{x.dispatchRadiusRange(CHAIN_RADIUS_MIN, CHAIN_RADIUS_MAX)}</p>}
        </>
      ) : null}
      <div className="field"><label htmlFor={`${m.market}-out-of-city`}>{x.outOfCity}</label>
        <input id={`${m.market}-out-of-city`} inputMode="decimal" value={v.outOfCity} placeholder={x.noCharge} onChange={(e) => setV({ ...v, outOfCity: e.target.value })} /></div>
      <p className="sub" style={{ marginBottom: 12 }}>{x.outOfCityHelp}{outCents ? ` ${x.outOfCityNow($(outCents))}` : ""}</p>
      {outOk ? null : <p className="err">{x.outOfCityRange($(OUT_OF_CITY_MAX_CENTS))}</p>}
      {JSON.stringify(v) !== JSON.stringify(init) ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !secOk || !radiusOk || !outOk || !searchOk}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

/** Same limits and defaults as the API (packages/dispatch/src/pickup-rules.ts). */
const DELAY_MIN = 3, DELAY_MAX = 60, NO_SHOW_MIN = 1, NO_SHOW_MAX = 30;
const PICKUP_DEFAULTS = { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5, max_stops: 3, max_taxis: 3 };
const MAX_STOPS_LIMIT = 5, MAX_TAXIS_LIMIT = 5;

function PickupRulesCard({ m, onSaved, onError }: CardProps) {
  const { t, x } = useFmt();
  const cur = { ...PICKUP_DEFAULTS, ...m.pickup_rules };
  const init = { warn: String(cur.delay_warn_min), alert: String(cur.delay_alert_min), wait: String(cur.no_show_wait_min), stops: String(cur.max_stops ?? PICKUP_DEFAULTS.max_stops), taxis: String(cur.max_taxis ?? PICKUP_DEFAULTS.max_taxis) };
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const warn = Number(v.warn), alert = Number(v.alert), wait = Number(v.wait), stops = Number(v.stops), taxis = Number(v.taxis);
  const int = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  const delayOk = int(warn, DELAY_MIN, DELAY_MAX) && int(alert, DELAY_MIN, DELAY_MAX) && alert >= warn;
  const waitOk = int(wait, NO_SHOW_MIN, NO_SHOW_MAX);
  const stopsOk = int(stops, 0, MAX_STOPS_LIMIT);
  const taxisOk = int(taxis, 1, MAX_TAXIS_LIMIT);
  async function save() {
    setBusy(true);
    try {
      await patch(m, { pickup_rules: { delay_warn_min: warn, delay_alert_min: alert, no_show_wait_min: wait, max_stops: stops, max_taxis: taxis }, reason: reason || undefined });
      await onSaved(x.pickupSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  const field = (k: "warn" | "alert" | "wait" | "stops" | "taxis", label: string) => (
    <div className="field"><label htmlFor={`${m.market}-pickup-${k}`}>{label}</label>
      <input id={`${m.market}-pickup-${k}`} inputMode="numeric" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
  );
  return (
    <div className="card">
      <h2>{x.pickupTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.pickupIntro}</p>
      {field("warn", x.pickupWarn)}
      {field("alert", x.pickupAlert)}
      {delayOk ? null : <p className="err">{x.pickupDelayRange(DELAY_MIN, DELAY_MAX)}</p>}
      {field("wait", x.pickupWait)}
      {waitOk ? null : <p className="err">{x.pickupWaitRange(NO_SHOW_MIN, NO_SHOW_MAX)}</p>}
      {field("stops", x.pickupStops)}
      {stopsOk ? null : <p className="err">{x.pickupStopsRange(MAX_STOPS_LIMIT)}</p>}
      {field("taxis", x.pickupTaxis)}
      {taxisOk ? null : <p className="err">{x.pickupTaxisRange(MAX_TAXIS_LIMIT)}</p>}
      {JSON.stringify(v) !== JSON.stringify(init) ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !delayOk || !waitOk || !stopsOk || !taxisOk}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

/** Same limits and defaults as the API (SCHEDULING_LIMITS in packages/dispatch/src/pickup-rules.ts). */
const SCHED_DEFAULTS = { lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 };
const SCHED_LIMITS = { lead_min: [15, 240], min_ahead_min: [15, 1440], max_days: [1, 90], reminder_min: [10, 1440], arrive_buffer_min: [0, 120] } as const;
type SchedKey = keyof typeof SCHED_DEFAULTS;

function SchedulingCard({ m, onSaved, onError }: CardProps) {
  const { t, x } = useFmt();
  const cur = { ...SCHED_DEFAULTS, ...m.scheduling };
  const keys = Object.keys(SCHED_DEFAULTS) as SchedKey[];
  const init = Object.fromEntries(keys.map((k) => [k, String(cur[k])])) as Record<SchedKey, string>;
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const n = Object.fromEntries(keys.map((k) => [k, Number(v[k])])) as Record<SchedKey, number>;
  const ok = keys.every((k) => Number.isInteger(n[k]) && n[k] >= SCHED_LIMITS[k][0] && n[k] <= SCHED_LIMITS[k][1]) && n.min_ahead_min >= n.lead_min;
  const labels: Record<SchedKey, string> = { lead_min: x.schedLead, min_ahead_min: x.schedAhead, max_days: x.schedDays, reminder_min: x.schedReminder, arrive_buffer_min: x.schedBuffer };
  async function save() {
    setBusy(true);
    try {
      await patch(m, { scheduling: n, reason: reason || undefined });
      await onSaved(x.schedSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.schedTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.schedIntro}</p>
      {keys.map((k) => (
        <div className="field" key={k}><label htmlFor={`${m.market}-sched-${k}`}>{labels[k]}</label>
          <input id={`${m.market}-sched-${k}`} inputMode="numeric" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
      ))}
      {ok ? null : <p className="err">{x.schedRange}</p>}
      {JSON.stringify(v) !== JSON.stringify(init) ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || !ok}>{t.common.save}</button><button className="secondary" onClick={() => setV(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

function BrandCard({ m, onSaved, onError }: CardProps) {
  const { lang, t, x } = useFmt();
  const init = {
    name: m.brand.name, tagline_fr: m.brand.tagline_fr ?? "", tagline_en: m.brand.tagline_en ?? "", powered_by: m.brand.powered_by,
    logo_url: m.brand.logo_url ?? "", color: m.brand.color ?? "", show_operator: m.receipt.show_operator,
  };
  const [b, setB] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const brand = {
    name: b.name.trim(), tagline_fr: b.tagline_fr.trim() || null, tagline_en: b.tagline_en.trim() || null, powered_by: b.powered_by,
    logo_url: b.logo_url.trim() || null, color: b.color.trim() || null,
  };
  const errors = brandErrors(brand, lang);
  const dirty = JSON.stringify(b) !== JSON.stringify(init);
  const text = (k: "name" | "tagline_fr" | "tagline_en" | "logo_url" | "color", label: string, ph?: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={`${m.market}-${k}`}>{label}</label>
      <input id={`${m.market}-${k}`} value={b[k]} placeholder={ph} onChange={(e) => setB({ ...b, [k]: e.target.value })} /></div>
  );
  async function save() {
    setBusy(true);
    try {
      await patch(m, { brand, receipt: { show_operator: b.show_operator }, reason: reason || undefined });
      await onSaved(x.brandSaved(m.market));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.brandTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        {x.preview} {brand.color ? <span className="swatch" style={{ background: brand.color }} /> : null}<strong>{brand.name || "—"}</strong>
        {brand.powered_by && brand.name !== "TransPo" ? ` · ${x.poweredBy}` : ""}{(lang === "en" ? brand.tagline_en : brand.tagline_fr) ? ` · ${t.drivers.quoted((lang === "en" ? brand.tagline_en : brand.tagline_fr)!)}` : ""}
      </p>
      <div className="row">{text("name", x.name)}{text("color", x.color, "#F2B705")}</div>
      <div className="row">{text("tagline_fr", x.taglineFr)}{text("tagline_en", x.taglineEn)}</div>
      <div className="row">{text("logo_url", x.logo, "https://…")}</div>
      <div className="row" style={{ marginBottom: 12 }}>
        <label><input type="checkbox" checked={b.powered_by} onChange={(e) => setB({ ...b, powered_by: e.target.checked })} /> {x.showPoweredBy}</label>
        <label><input type="checkbox" checked={b.show_operator} onChange={(e) => setB({ ...b, show_operator: e.target.checked })} /> {x.showOperator}</label>
      </div>
      {errors.map((e) => <p key={e} className="err">{e}</p>)}
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>{t.common.save}</button><button className="secondary" onClick={() => setB(init)}>{t.common.cancel}</button></div>
        </>
      ) : null}
    </div>
  );
}

type OperatorForm = {
  legal_name: string; display_name: string; address: string; gst_hst_number: string; qst_number: string; neq: string; ctq_number: string;
  logo_url: string; services: ServiceType[]; markets: string[];
};
const emptyOperator: OperatorForm = {
  legal_name: "", display_name: "", address: "", gst_hst_number: "", qst_number: "", neq: "", ctq_number: "", logo_url: "", services: ["taxi"], markets: [],
};

/**
 * Exploitants: every taxi and delivery company, shown under its legal name on receipts, driver
 * statements and accounting. "Add operator" opens an empty form; each operator can be edited in place.
 */
function OperatorsCard({ onSaved, onError }: { onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const { t, x } = useFmt();
  const [data, setData] = useState<AdminOperators>();
  const [editing, setEditing] = useState<string | "new">();
  // The page passes a new onError each render: keep the latest without reloading every time.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const load = useCallback(async () => {
    try { setData(await adminClient().admin.operators()); } catch (e) { onErrorRef.current(e); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const saved = async (msg: string) => { setEditing(undefined); await load(); await onSaved(msg); };
  if (!data) return null;
  const svc = (s: ServiceType) => (s === "taxi" ? t.common.taxi : t.common.parcel);
  return (
    <div className="card">
      <h2>{x.operatorsTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>{x.operatorsIntro}</p>
      {data.operators.map((o) => editing === o.code ? (
        <OperatorEditor key={o.code} data={data} op={o} onDone={saved} onCancel={() => setEditing(undefined)} onError={onError} />
      ) : (
        <div key={o.code} className="row" style={{ alignItems: "flex-start", justifyContent: "space-between", borderBottom: "1px solid var(--line, #e5e7eb)", padding: "8px 0" }}>
          <div>
            <strong>{o.legal_name}</strong>{o.display_name !== o.legal_name ? ` (${o.display_name})` : ""}
            <div className="sub">{o.services.map(svc).join(" + ")}{o.address ? ` · ${o.address}` : ""}</div>
            <div className="sub">
              {[o.gst_hst_number ? `${x.gst} ${o.gst_hst_number}` : "", o.qst_number ? `${x.qst} ${o.qst_number}` : "", o.ctq_number ? `CTQ ${o.ctq_number}` : ""].filter(Boolean).join(" · ")}
            </div>
            <div className="sub">
              {x.runsIn} {o.markets.length ? o.markets.map((m) => `${m.name} (${[m.taxi ? svc("taxi") : "", m.parcel ? svc("parcel") : ""].filter(Boolean).join(" + ")})`).join(", ") : x.noMarkets}
            </div>
          </div>
          <button className="secondary" onClick={() => setEditing(o.code)} disabled={!!editing}>{t.common.edit}</button>
        </div>
      ))}
      {editing === "new" ? (
        <OperatorEditor data={data} onDone={saved} onCancel={() => setEditing(undefined)} onError={onError} />
      ) : (
        <div className="row" style={{ marginTop: 12 }}><button onClick={() => setEditing("new")} disabled={!!editing}>+ {x.addOperator}</button></div>
      )}
    </div>
  );
}

function OperatorEditor({ data, op, onDone, onCancel, onError }: {
  data: AdminOperators; op?: AdminOperator; onDone: (msg: string) => Promise<void>; onCancel: () => void; onError: (e: unknown) => void;
}) {
  const { t, x } = useFmt();
  const init: OperatorForm = op ? {
    legal_name: op.legal_name, display_name: op.display_name, address: op.address ?? "", gst_hst_number: op.gst_hst_number ?? "",
    qst_number: op.qst_number ?? "", neq: op.neq ?? "", ctq_number: op.ctq_number ?? "", logo_url: op.logo_url ?? "",
    services: op.services, markets: op.markets.map((m) => m.market),
  } : emptyOperator;
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const errors = [
    ...(!v.legal_name.trim() ? [x.legalNameRequired] : []),
    ...(!v.services.length ? [x.servicesRequired] : []),
    ...(v.gst_hst_number && !/^\d{9}\s?RT\s?\d{4}$/i.test(v.gst_hst_number.trim()) ? [x.gstFormat] : []),
    ...(v.qst_number && !/^\d{10}\s?TQ\s?\d{4}$/i.test(v.qst_number.trim()) ? [x.qstFormat] : []),
    ...(v.neq && !/^\d{10}$/.test(v.neq.trim()) ? [x.neqFormat] : []),
    ...(v.logo_url && !/^https:\/\/\S+$/.test(v.logo_url.trim()) ? [x.logoFormat] : []),
  ];
  const id = op?.code ?? "new-operator";
  const svc = (s: ServiceType) => (s === "taxi" ? t.common.taxi : t.common.parcel);
  // Which operators this one would replace, per market and service.
  const names = new Map(data.operators.map((o) => [o.code, o.legal_name]));
  const replaced = data.markets.filter((m) => v.markets.includes(m.market)).flatMap((m) => v.services
    .map((s) => ({ s, cur: m[s] }))
    .filter(({ cur }) => cur && cur !== op?.code)
    .map(({ s, cur }) => x.replaces(svc(s), m.name, names.get(cur!) ?? cur!)));
  const text = (k: Exclude<keyof OperatorForm, "services" | "markets">, label: string, placeholder?: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={`${id}-${k}`}>{label}</label>
      <input id={`${id}-${k}`} value={v[k]} placeholder={placeholder} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
  );
  const toggle = <T extends string>(list: T[], item: T, on: boolean) => (on ? [...list.filter((y) => y !== item), item] : list.filter((y) => y !== item));
  async function save() {
    setBusy(true);
    const body = {
      legal_name: v.legal_name.trim(), display_name: v.display_name.trim() || v.legal_name.trim(), address: v.address.trim() || null,
      gst_hst_number: v.gst_hst_number.trim() || null, qst_number: v.qst_number.trim() || null, neq: v.neq.trim() || null,
      ctq_number: v.ctq_number.trim() || null, logo_url: v.logo_url.trim() || null, services: v.services, markets: v.markets, reason: reason || undefined,
    };
    try {
      if (op) {
        await adminClient().admin.updateOperator(op.code, body);
        await onDone(x.operatorSaved(body.legal_name));
      } else {
        await adminClient().admin.createOperator(body);
        await onDone(x.operatorCreated(body.legal_name));
      }
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div style={{ border: "1px solid var(--line, #e5e7eb)", borderRadius: 8, padding: 12, margin: "8px 0" }}>
      <h3 style={{ marginTop: 0 }}>{op ? x.operatorTitle(op.legal_name) : x.newOperatorTitle}</h3>
      <div className="row">{text("legal_name", x.legalName, "Pro Taxi Gatineau Inc.")}{text("display_name", x.displayName, "Pro Taxi")}</div>
      <div className="row">{text("address", x.address)}</div>
      <div className="row">{text("gst_hst_number", x.gst, "123456789RT0001")}{text("qst_number", x.qst, "1234567890TQ0001")}</div>
      <div className="row">{text("neq", x.neq)}{text("ctq_number", x.ctq)}</div>
      <div className="row">{text("logo_url", x.logoUrl, "https://…")}</div>
      <div className="row" style={{ marginBottom: 8 }}>
        <strong>{x.services}</strong>
        {(["taxi", "parcel"] as const).map((s) => (
          <label key={s}><input type="checkbox" checked={v.services.includes(s)} onChange={(e) => setV({ ...v, services: toggle(v.services, s, e.target.checked) })} /> {svc(s)}</label>
        ))}
      </div>
      <div className="row" style={{ marginBottom: 8, flexWrap: "wrap" }}>
        <strong>{x.markets}</strong>
        {data.markets.map((m) => (
          <label key={m.market}><input type="checkbox" checked={v.markets.includes(m.market)} onChange={(e) => setV({ ...v, markets: toggle(v.markets, m.market, e.target.checked) })} /> {m.name}</label>
        ))}
      </div>
      {replaced.map((r) => <p key={r} className="banner">{r}</p>)}
      {errors.map((e) => <p key={e} className="err">{e}</p>)}
      <Reason value={reason} onChange={setReason} />
      <div className="row">
        <button onClick={save} disabled={busy || errors.length > 0}>{op ? t.common.save : x.addOperator}</button>
        <button className="secondary" onClick={onCancel}>{t.common.cancel}</button>
      </div>
    </div>
  );
}

function TariffsCard({ rows, onSaved, onError }: { rows: TariffRow[]; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const { lang, t, x, $ } = useFmt();
  const PERIOD = x.period;
  const svc = (st: string) => (st === "taxi" ? t.common.taxi : t.common.parcel).toLowerCase();
  const [editing, setEditing] = useState<string>();
  const [v, setV] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const row = rows.find((r) => r.id === editing);
  const edit: TariffEdit | null = useMemo(() => (row ? {
    base_fare_cents: cents(v.base ?? ""), per_km_cents: Math.round(num(v.km ?? "") * 10000) / 100, per_min_wait_cents: Math.round(num(v.wait ?? "") * 10000) / 100,
    min_fare_cents: cents(v.min ?? ""), multiplier: num(v.mult ?? ""), max_surge_multiplier: num(v.surge ?? ""),
  } : null), [row, v]);
  const errors = row && edit ? tariffEditErrors(row.service_type, edit, lang) : [];

  function start(r: TariffRow) {
    setEditing(r.id); setReason("");
    setV({ base: dollars(r.base_fare_cents), km: (r.per_km_cents / 100).toFixed(2), wait: (r.per_min_wait_cents / 100).toFixed(2), min: dollars(r.min_fare_cents ?? 0), mult: String(r.multiplier), surge: String(r.max_surge_multiplier) });
  }
  async function save() {
    if (!row || !edit) return;
    setBusy(true);
    try {
      await adminClient().admin.updateTariff(row.id, { ...edit, reason: reason || undefined });
      setEditing(undefined);
      await onSaved(x.tariffSaved(row.jurisdiction_code, svc(row.service_type), PERIOD[row.period] ?? row.period));
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  const input = (k: string, label: string, disabled = false) => (
    <div className="field"><label>{label}</label><input type="number" step="0.01" value={v[k] ?? ""} disabled={disabled} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
  );
  return (
    <div className="card">
      <h2>{x.tariffsTitle}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        {x.tariffsIntro}
      </p>
      <table>
        <thead><tr><th>{x.tariffCols.area}</th><th>{x.tariffCols.service}</th><th>{x.tariffCols.period}</th><th>{x.tariffCols.base}</th><th>{x.tariffCols.km}</th><th>{x.tariffCols.wait}</th><th>{x.tariffCols.min}</th><th>{x.tariffCols.surge}</th><th>{x.tariffCols.v}</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={r.id === editing ? "selected" : undefined}>
              <td>{r.jurisdiction_code}</td>
              <td><span className={`pill ${r.service_type}`}>{svc(r.service_type)}</span></td>
              <td>{PERIOD[r.period] ?? r.period} ({r.window_start}–{r.window_end}){r.multiplier !== 1 ? ` ×${r.multiplier}` : ""}</td>
              <td>{$(r.base_fare_cents)}</td><td>{$(r.per_km_cents)}</td><td>{$(r.per_min_wait_cents)}</td><td>{$(r.min_fare_cents ?? 0)}</td>
              <td>{r.max_surge_multiplier.toFixed(1)}×</td><td>{r.version}</td>
              <td><button className="secondary" onClick={() => start(r)}>{t.common.edit}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {row ? (
        <div style={{ marginTop: 16 }}>
          <h3>{row.jurisdiction_code} · {svc(row.service_type)} · {PERIOD[row.period] ?? row.period}{row.taxes_included ? x.taxesIncluded : ""}</h3>
          <div className="row">
            {input("base", x.base)}{input("km", x.perKm)}{input("wait", x.perMin)}{input("min", x.minimum)}
            {input("mult", x.mult, row.service_type === "taxi")}{input("surge", x.surge, row.service_type === "taxi")}
          </div>
          {errors.map((e) => <p key={e} className="err">{e}</p>)}
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>{x.saveVersion}</button><button className="secondary" onClick={() => setEditing(undefined)}>{t.common.cancel}</button></div>
        </div>
      ) : null}
    </div>
  );
}

function NewMarketCard({ data, onSaved, onError }: { data: AdminMarkets; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const { t, x, pct } = useFmt();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  if (!data.available_jurisdictions.length) return null;
  async function create() {
    setBusy(true);
    try {
      await adminClient().admin.createMarket(code);
      await onSaved(x.marketCreated(code, pct(data.default_fee_rate)));
      setCode("");
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>{x.newMarket}</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        {x.newMarketIntro(pct(data.default_fee_rate))}
      </p>
      <div className="row">
        <div className="field"><label>{x.area_}</label>
          <select value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">{t.common.choose}</option>
            {data.available_jurisdictions.map((j) => <option key={j.code} value={j.code}>{j.name} ({j.code})</option>)}
          </select></div>
        <button onClick={create} disabled={!code || busy}>{t.common.create}</button>
      </div>
    </div>
  );
}

function HistoryCard({ changes }: { changes: SettingsChange[] }) {
  const { lang, t, x } = useFmt();
  const describe = useDescribe();
  return (
    <div className="card">
      <h2>{x.history}</h2>
      <table>
        <thead><tr><th>{x.historyCols.when}</th><th>{x.historyCols.who}</th><th>{x.historyCols.what}</th><th>{x.historyCols.before}</th><th>{x.historyCols.after}</th><th>{x.historyCols.reason}</th></tr></thead>
        <tbody>
          {changes.map((c) => (
            <tr key={c.id}>
              <td>{new Date(c.changed_at).toLocaleString(tag(lang), { dateStyle: "short", timeStyle: "short" })}</td>
              <td>{c.changed_by_name ?? "—"}</td>
              <td>{x.area[c.area]} · {c.area === "driver_tax" ? c.target.slice(0, 8) : c.area === "rating_reasons" ? t.ratings.reasonsOf[c.target as RatedSide] : c.target}</td>
              <td>{describe(c.before)}</td>
              <td><strong>{describe(c.after)}</strong></td>
              <td>{c.reason ?? ""}</td>
            </tr>
          ))}
          {changes.length === 0 ? <tr><td colSpan={6}>{x.noChanges}</td></tr> : null}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Which Stripe account takes which service (taxi rides, parcel deliveries), as the server is set up.
 * Read-only: the keys live in the server environment and are never sent to the portal.
 */
function StripeAccountsCard() {
  const { lang, t, x } = useFmt();
  const st = x.stripe;
  const [data, setData] = useState<{ enabled: boolean; accounts: StaffPaymentAccount[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    adminClient().admin.paymentAccounts().then(setData, (e) => setError(errorText(e, lang)));
  }, [lang]);
  const yes = (v: boolean | null) => (v == null ? "—" : <span className={`status ${v ? "in_progress" : "requested"}`}>{v ? st.set : st.missing}</span>);
  return (
    <div className="card">
      <h2>{st.title}</h2>
      <p className="sub">{st.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {data && !data.enabled ? <p>{st.off}</p> : null}
      {data?.accounts.length === 1 ? <p className="sub">{st.one}</p> : null}
      {data?.accounts.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th /><th>{st.services}</th><th>{st.label}</th><th>{st.owner}</th><th>{st.mode}</th><th>{st.pk}</th><th>{st.webhook}</th><th>{st.connect}</th></tr></thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.key}>
                  <td><strong>{st.key[a.key]}</strong>{a.error ? <div className="sub" style={{ color: "var(--danger)" }}>{st.unreachable(a.error)}</div> : null}</td>
                  <td>{a.services.map((s) => (s === "taxi" ? t.common.taxi : t.common.parcel)).join(", ")}</td>
                  <td>{a.label ?? "—"}</td>
                  <td>{a.stripe_name ?? "—"}{a.stripe_account_id ? <div className="sub"><code>{a.stripe_account_id}</code></div> : null}</td>
                  <td>{st.modes[a.mode] ?? a.mode}</td>
                  <td>{yes(a.publishable_key_set)}</td><td>{yes(a.webhook_secret_set)}</td><td>{yes(a.connect_webhook_secret_set)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
