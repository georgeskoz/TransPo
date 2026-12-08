"use client";
import { useEffect, useMemo, useState } from "react";
import { money, type TariffRow } from "@transpo/client";
import { mergeTaxRules, presets, quote, type TariffProfile } from "@transpo/pricing";
import { adminClient } from "../api";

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
  const [rows, setRows] = useState<TariffRow[]>();
  const [error, setError] = useState<string>();
  const [kmv, setKm] = useState(10);
  const [wait, setWait] = useState(4);

  useEffect(() => { adminClient().admin.tariffs().then(setRows).catch((e) => setError(String(e.message ?? e))); }, []);

  const sims = useMemo(() => (rows ?? []).map((r) => {
    const q = quote(toProfile(r), mergeTaxRules(TAX[r.jurisdiction_code] ?? [presets.ON_TAX]), {
      service_type: r.service_type, operator_type: "taxi", distance_m: kmv * 1000, wait_seconds: wait * 60,
    });
    return { r, q };
  }), [rows, kmv, wait]);

  return (
    <>
      <h1>Tarifs</h1>
      <p className="sub">Taxis : aucune tarification dynamique (multiplicateur maximum 1,0). Livraison : multiplicateur configurable.</p>
      {error ? <div className="banner danger">API : {error}. Vérifiez le jeton admin et NEXT_PUBLIC_API_URL.</div> : null}
      <div className="card">
        <div className="row">
          <div><label>Distance (km)</label><input type="number" value={kmv} min={0} onChange={(e) => setKm(Number(e.target.value))} /></div>
          <div><label>Attente (min)</label><input type="number" value={wait} min={0} onChange={(e) => setWait(Number(e.target.value))} /></div>
          <p className="sub" style={{ margin: 0 }}>Simulateur : total client sans pourboire, calculé par le même moteur que l’application (livraison simulée avec les taxes du Québec).</p>
        </div>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>Territoire</th><th>Service</th><th>Période</th><th>Prise en charge</th><th>/km</th><th>/min</th><th>Taxes</th><th>Surge max</th><th>v</th><th>Simulation</th></tr></thead>
          <tbody>
            {sims.map(({ r, q }) => (
              <tr key={r.id}>
                <td>{r.jurisdiction_code}</td>
                <td><span className={`pill ${r.service_type}`}>{r.service_type}</span></td>
                <td>{r.period} ({r.window_start}–{r.window_end}){r.multiplier !== 1 ? ` ×${r.multiplier}` : ""}</td>
                <td>{money(r.base_fare_cents)}</td>
                <td>{money(r.per_km_cents)}</td>
                <td>{money(r.per_min_wait_cents)}</td>
                <td>{r.taxes_included ? "incluses" : "en sus"}</td>
                <td>{r.max_surge_multiplier.toFixed(1)}×</td>
                <td>{r.version}</td>
                <td><strong>{money(q.total_cents)}</strong></td>
              </tr>
            ))}
            {!rows && !error ? <tr><td colSpan={10}>Chargement…</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
