"use client";
import { useEffect, useMemo, useState } from "react";
import { errorText, money, type TariffRow } from "@transpo/client";
import { mergeTaxRules, presets, quote, type TariffProfile } from "@transpo/pricing";
import { adminClient } from "../api";
import { useLang } from "../i18n";

const TAX: Record<string, Parameters<typeof mergeTaxRules>[0]> = {
  "CA-QC": [presets.QC_TAX],
  "CA-ON-OTTAWA": [presets.OTTAWA_TAX, presets.ON_TAX],
  CA: [presets.QC_TAX],
};

function toProfile(r: TariffRow): TariffProfile {
  return {
    id: r.id, service_type: r.service_type, period: r.period as TariffProfile["period"], window_start: r.window_start, window_end: r.window_end,
    base_fare_cents: r.base_fare_cents, per_km_cents: r.per_km_cents, per_min_wait_cents: r.per_min_wait_cents,
    min_fare_cents: 0, multiplier: r.multiplier ?? 1, max_surge_multiplier: r.max_surge_multiplier, surcharges: [], taxes_included: r.taxes_included,
  };
}

export default function TariffsPage() {
  const { lang, t } = useLang();
  const x = t.tariffs;
  const [rows, setRows] = useState<TariffRow[]>();
  const [error, setError] = useState<string>();
  const [kmv, setKm] = useState(10);
  const [wait, setWait] = useState(4);

  useEffect(() => { adminClient().admin.tariffs().then(setRows).catch((e) => setError(errorText(e, lang))); }, [lang]);

  const sims = useMemo(() => (rows ?? []).map((r) => {
    const q = quote(toProfile(r), mergeTaxRules(TAX[r.jurisdiction_code] ?? [presets.ON_TAX]), {
      service_type: r.service_type, operator_type: "taxi", distance_m: kmv * 1000, wait_seconds: wait * 60,
    });
    return { r, q };
  }), [rows, kmv, wait]);

  return (
    <>
      <h1>{t.nav.tariffs}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error} {x.apiHint}</div> : null}
      <div className="card">
        <div className="row">
          <div><label>{x.distance}</label><input type="number" value={kmv} min={0} onChange={(e) => setKm(Number(e.target.value))} /></div>
          <div><label>{x.wait}</label><input type="number" value={wait} min={0} onChange={(e) => setWait(Number(e.target.value))} /></div>
          <p className="sub" style={{ margin: 0 }}>{x.simHint}</p>
        </div>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>{x.cols.area}</th><th>{x.cols.service}</th><th>{x.cols.period}</th><th>{x.cols.base}</th><th>{x.cols.km}</th><th>{x.cols.min}</th><th>{x.cols.taxes}</th><th>{x.cols.surge}</th><th>{x.cols.v}</th><th>{x.cols.sim}</th></tr></thead>
          <tbody>
            {sims.map(({ r, q }) => (
              <tr key={r.id}>
                <td>{r.jurisdiction_code}</td>
                <td><span className={`pill ${r.service_type}`}>{r.service_type === "taxi" ? t.common.taxi : t.common.parcel}</span></td>
                <td>{t.settings.period[r.period] ?? r.period} ({r.window_start}–{r.window_end}){r.multiplier !== 1 ? ` ×${r.multiplier}` : ""}</td>
                <td>{money(r.base_fare_cents, lang)}</td>
                <td>{money(r.per_km_cents, lang)}</td>
                <td>{money(r.per_min_wait_cents, lang)}</td>
                <td>{r.taxes_included ? x.included : x.extra}</td>
                <td>{r.max_surge_multiplier.toFixed(1)}×</td>
                <td>{r.version}</td>
                <td><strong>{money(q.total_cents, lang)}</strong></td>
              </tr>
            ))}
            {!rows && !error ? <tr><td colSpan={10}>{t.common.loading}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
