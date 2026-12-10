"use client";
import { useCallback, useEffect, useState } from "react";
import { money, type AdminMarket, type PlatformFeeReport } from "@transpo/client";
import { adminClient } from "../api";

const $ = (c: number) => money(c, "fr");
const pct = (r: number) => `${(r * 100).toLocaleString("fr-CA", { maximumFractionDigits: 2 })} %`;
const rule = (r: { rate: number; flat_cents: number }) => (r.flat_cents ? `${pct(r.rate)} + ${$(r.flat_cents)}` : pct(r.rate));
const SERVICE: Record<string, string> = { taxi: "Taxi", parcel: "Livraison" };

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * TransPo's fee per market (Pro Taxi in Quebec, TransPo elsewhere) and what it brought in.
 * The fee is taken from the driver's share of each paid trip; riders never pay it.
 */
export default function FeesPage() {
  const [markets, setMarkets] = useState<AdminMarket[]>();
  const [defaultRate, setDefaultRate] = useState(0);
  const [period, setPeriod] = useState(currentMonth());
  const [report, setReport] = useState<PlatformFeeReport>();
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const api = adminClient().admin;
      const m = await api.markets();
      setMarkets(m.markets); setDefaultRate(m.default_fee_rate);
      setReport(await api.platformFees(period));
    } catch (e) { setError(String((e as Error).message ?? e)); }
  }, [period]);
  useEffect(() => { void load(); }, [load]);

  function startEdit(m: AdminMarket) {
    setEdit({
      market: m.market,
      taxiRate: String(m.platform_fee.taxi.rate * 100), taxiFlat: String(m.platform_fee.taxi.flat_cents / 100),
      parcelRate: String(m.platform_fee.parcel.rate * 100), parcelFlat: String(m.platform_fee.parcel.flat_cents / 100),
    });
  }
  async function save() {
    const n = (v: string) => Number(v.replace(",", "."));
    const fees = {
      taxi: { rate: n(edit.taxiRate!) / 100, flat_cents: Math.round(n(edit.taxiFlat!) * 100) },
      parcel: { rate: n(edit.parcelRate!) / 100, flat_cents: Math.round(n(edit.parcelFlat!) * 100) },
    };
    try {
      await adminClient().admin.setMarketFees(edit.market!, fees);
      setNotice(`Frais de ${edit.market} enregistrés. Les courses déjà réservées gardent leurs anciens frais.`);
      setEdit({});
      await load();
    } catch (e) { setNotice(`Erreur : ${String((e as Error).message ?? e)}`); }
  }

  const field = (k: string, label: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={k}>{label}</label>
      <input id={k} inputMode="decimal" value={edit[k] ?? ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></div>
  );

  return (
    <>
      <h1>Frais de plateforme</h1>
      <p className="sub">
        TransPo perçoit le paiement dans l’application et garde des frais sur chaque course payée, pris sur la part du chauffeur.
        Le client ne les paie jamais. Ailleurs que dans les marchés ci-dessous : TransPo, {pct(defaultRate)} (PLATFORM_FEE_RATE). Tous les réglages (frais, TPS/TVQ, tarifs, marque) et leur historique sont dans <a href="/settings">Paramètres</a>.
      </p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      {markets?.map((m) => (
        <div className="card" key={m.id}>
          <h2>{m.brand.name} · {m.jurisdiction_name} ({m.market})</h2>
          {m.platform_fee.placeholder ? (
            <div className="banner danger">Valeurs provisoires : aucun taux n’a encore été convenu avec {m.operator?.display_name ?? "l’exploitant"}. Fixez-les avant les vrais paiements.</div>
          ) : null}
          <p>
            Affiché aux clients : <strong>{m.brand.name}</strong>{m.brand.powered_by ? " · Propulsé par TransPo" : ""}
            {m.brand.tagline_fr ? ` · « ${m.brand.tagline_fr} »` : ""}<br />
            Exploitant : {m.operator ? `${m.operator.legal_name}${m.operator.ctq_number ? ` (CTQ ${m.operator.ctq_number})` : " (no CTQ à saisir)"}` : "aucun"}
            {m.receipt.show_operator ? " · imprimé sur les reçus" : ""}<br />
            Frais TransPo : taxi <strong>{rule(m.platform_fee.taxi)}</strong> · livraison <strong>{rule(m.platform_fee.parcel)}</strong> (version {m.version})
          </p>
          {edit.market === m.market ? (
            <>
              <div className="row">{field("taxiRate", "Taxi : % du tarif avant taxes")}{field("taxiFlat", "Taxi : montant fixe ($)")}</div>
              <div className="row">{field("parcelRate", "Livraison : % du prix avant taxes")}{field("parcelFlat", "Livraison : montant fixe ($)")}</div>
              <div className="row"><button onClick={save}>Enregistrer</button><button className="secondary" onClick={() => setEdit({})}>Annuler</button></div>
            </>
          ) : <button onClick={() => startEdit(m)}>Modifier les frais</button>}
        </div>
      ))}

      <div className="card">
        <h2>Frais perçus</h2>
        <div className="row">
          <div><label htmlFor="period">Période</label>
            <input id="period" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-12 ou 2026-Q4" /></div>
        </div>
        {report ? (
          <table>
            <thead><tr><th>Marché</th><th>Exploitant</th><th>Service</th><th>Courses</th><th>Payé par les clients</th><th>Remboursé</th><th>Frais TransPo</th><th>Après remboursements</th><th>Versé aux chauffeurs</th></tr></thead>
            <tbody>
              {report.summary.map((g) => (
                <tr key={`${g.market}${g.operator_code}${g.service_type}`}>
                  <td>{g.market}</td><td>{g.operator_code ?? "—"}</td><td>{SERVICE[g.service_type]}</td><td>{g.trips}</td>
                  <td>{$(g.charged_cents)}</td><td>{$(g.refunded_cents)}</td><td>{$(g.fee_cents)}</td><td><strong>{$(g.fee_net_cents)}</strong></td><td>{$(g.paid_out_cents)}</td>
                </tr>
              ))}
              {report.summary.length === 0 ? <tr><td colSpan={9}>Aucune course payée dans cette période.</td></tr> : null}
            </tbody>
          </table>
        ) : null}
        {report ? <p className="sub">Total : {report.total.trips} courses, frais {$(report.total.fee_net_cents)} après remboursements. Le détail par course est dans l’export CSV de l’API (format=csv).</p> : null}
      </div>
    </>
  );
}
