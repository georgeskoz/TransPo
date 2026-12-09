"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  money, type AdminMarket, type AdminMarkets, type MarketPatch, type SettingsChange, type TariffRow, type TaxRemitterMode,
} from "@transpo/client";
import { brandErrors, tariffEditErrors, type TariffEdit } from "@transpo/pricing";
import { adminClient } from "../api";

/**
 * Paramètres: every business setting staff can change without a developer, per market, with a log
 * of who changed what and when. Each save makes a new version: trips already booked keep the rules
 * they were priced with. Only staff with the 'admin' role can save (reviewers see the page read-only).
 */

const $ = (c: number) => money(c, "fr");
const pct = (r: number) => `${(r * 100).toLocaleString("fr-CA", { maximumFractionDigits: 2 })} %`;
const num = (v: string) => Number(String(v).replace(",", ".").trim());
const cents = (v: string) => Math.round(num(v) * 100);
const dollars = (c: number) => (c / 100).toFixed(2);

const TAX: Record<TaxRemitterMode, { title: string; text: string }> = {
  driver: {
    title: "Le chauffeur remet la TPS/TVQ",
    text: "La taxe payée par le client est versée au chauffeur avec sa part de la course. Il la déclare et la remet lui-même à Revenu Québec. Le reçu porte ses numéros de TPS et de TVQ.",
  },
  agent: {
    title: "TransPo remet la TPS/TVQ pour le chauffeur",
    text: "TransPo garde la taxe et la remet à Revenu Québec au nom du chauffeur ; le chauffeur reste le fournisseur (ses numéros sur le reçu) et reçoit un relevé. Suppose une entente avec Revenu Québec.",
  },
  platform: {
    title: "TransPo est le fournisseur",
    text: "TransPo vend la course et remet la taxe comme sa propre vente. Les numéros de TransPo sont imprimés sur le reçu ; le chauffeur est payé sans taxe.",
  },
};
const AREA: Record<SettingsChange["area"], string> = {
  market: "Nouveau marché", platform_fee: "Frais TransPo", brand: "Marque", receipt: "Reçus", tax: "TPS/TVQ",
  operator: "Exploitant", tariff: "Tarif", driver_tax: "TPS/TVQ d’un chauffeur",
};

function describe(v: unknown): string {
  if (v == null) return "—";
  if (typeof v !== "object") return String(v);
  const o = v as Record<string, unknown>;
  if ("taxi" in o && "parcel" in o) {
    const r = (x: { rate: number; flat_cents: number }) => (x.flat_cents ? `${pct(x.rate)} + ${$(x.flat_cents)}` : pct(x.rate));
    return `taxi ${r(o.taxi as never)} · livraison ${r(o.parcel as never)}`;
  }
  if ("remitter" in o || "tax_remitter" in o || Object.keys(o).length === 0) {
    const m = (o.remitter ?? o.tax_remitter) as TaxRemitterMode | null | undefined;
    return m ? TAX[m].title : "Valeur par défaut du serveur";
  }
  if ("base_fare_cents" in o) {
    const t = o as unknown as TariffEdit;
    return `${$(t.base_fare_cents)} + ${$(t.per_km_cents)}/km + ${$(t.per_min_wait_cents)}/min, min ${$(t.min_fare_cents)}, ×${t.multiplier}, demande max ×${t.max_surge_multiplier}`;
  }
  return Object.entries(o).filter(([, x]) => x !== null && x !== "").map(([k, x]) => `${k}: ${String(x)}`).join(" · ");
}

export default function SettingsPage() {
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
    } catch (e) { setError(String((e as Error).message ?? e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const market = data?.markets.find((m) => m.market === code);
  const done = async (msg: string) => { setNotice(msg); await load(); };
  const fail = (e: unknown) => {
    const err = e as { message?: string; body?: { errors?: string[] }; status?: number };
    setNotice(err.status === 403 ? "Seul le personnel « admin » peut modifier les paramètres." : `Erreur : ${err.body?.errors?.join(" ") ?? String(err.message ?? e)}`);
  };

  return (
    <>
      <h1>Paramètres</h1>
      <p className="sub">
        Frais, TPS/TVQ, tarifs, marque et exploitant, par marché. Chaque enregistrement crée une nouvelle version : les courses déjà réservées gardent
        leurs règles. Tout changement est gardé dans l’historique (qui, quand, avant, après, raison).
      </p>
      {error ? <div className="banner danger">API : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      {data ? (
        <div className="settings-tabs">
          {data.markets.map((m) => (
            <button key={m.market} className={m.market === code ? undefined : "secondary"} onClick={() => setCode(m.market)}>
              {m.brand.name} · {m.market}
            </button>
          ))}
        </div>
      ) : <p>Chargement…</p>}

      {market ? (
        <div key={`${market.market}:${market.version}`}>
          <TaxCard m={market} onSaved={done} onError={fail} />
          <FeesCard m={market} onSaved={done} onError={fail} />
          <BrandCard m={market} onSaved={done} onError={fail} />
          {market.operator ? <OperatorCard m={market} onSaved={done} onError={fail} /> : null}
        </div>
      ) : null}

      {tariffs ? <TariffsCard rows={tariffs} onSaved={done} onError={fail} /> : null}
      {data ? <NewMarketCard data={data} onSaved={done} onError={fail} /> : null}
      {changes ? <HistoryCard changes={changes} /> : null}
    </>
  );
}

type CardProps = { m: AdminMarket; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void };

function Reason({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="field"><label>Raison du changement (gardée dans l’historique)</label>
      <input value={value} maxLength={500} onChange={(e) => onChange(e.target.value)} placeholder="ex. décision de M. Kozah, avis du comptable" /></div>
  );
}

async function patch(m: AdminMarket, p: MarketPatch) {
  return adminClient().admin.updateMarket(m.market, p);
}

function TaxCard({ m, onSaved, onError }: CardProps) {
  const [choice, setChoice] = useState<TaxRemitterMode | "">(m.tax.remitter ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = choice !== (m.tax.remitter ?? "");
  const next = choice || m.tax.default_remitter;
  async function save() {
    if (!window.confirm(`${m.market} : « ${TAX[next].title} » pour les courses terminées à partir de maintenant. Confirmer ?`)) return;
    setBusy(true);
    try {
      await patch(m, { tax: { remitter: choice || null }, reason: reason || undefined });
      await onSaved(`${m.market} : TPS/TVQ « ${TAX[next].title} » à partir de maintenant.`);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>TPS/TVQ : qui remet la taxe des courses ?</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        En vigueur : <strong>{TAX[m.tax.in_force].title}</strong>{m.tax.remitter ? "" : " (valeur par défaut du serveur)"}.
        {m.driver_tax_exceptions ? ` ${m.driver_tax_exceptions} chauffeur(s) ont leur propre réglage (page Chauffeurs).` : " Une exception par chauffeur se règle dans la page Chauffeurs."}
      </p>
      {(["", "driver", "agent", "platform"] as const).map((k) => (
        <label key={k || "default"} className={`choice${choice === k ? " on" : ""}`}>
          <input type="radio" name={`tax-${m.market}`} checked={choice === k} onChange={() => setChoice(k)} />
          <span>
            <strong>{k ? TAX[k].title : `Valeur par défaut du serveur : ${TAX[m.tax.default_remitter].title.charAt(0).toLowerCase() + TAX[m.tax.default_remitter].title.slice(1)}`}</strong>
            {k ? TAX[k].text : "QC_TAX_REMITTER au Québec, PAYMENTS_TAX_REMITTER ailleurs. C’est le fonctionnement actuel."}
          </span>
        </label>
      ))}
      <p className="sub" style={{ margin: "8px 0 12px" }}>
        Le choix est une décision juridique et comptable (voir docs/QUEBEC.md, questions ouvertes). Il s’applique aux courses terminées après
        l’enregistrement ; chaque course garde le mode sous lequel elle a été réglée (reçu, versement au chauffeur et relevés TPS/TVQ concordent).
      </p>
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy}>Enregistrer</button><button className="secondary" onClick={() => setChoice(m.tax.remitter ?? "")}>Annuler</button></div>
        </>
      ) : null}
    </div>
  );
}

function FeesCard({ m, onSaved, onError }: CardProps) {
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
    ...[["Taxi", fees.taxi], ["Livraison", fees.parcel]].flatMap(([label, r]) => {
      const x = r as { rate: number; flat_cents: number };
      const out: string[] = [];
      if (!Number.isFinite(x.rate) || x.rate < 0 || x.rate > 0.5) out.push(`${label} : pourcentage entre 0 et 50.`);
      if (!Number.isInteger(x.flat_cents) || x.flat_cents < 0 || x.flat_cents > 10_000) out.push(`${label} : montant fixe entre 0 et 100 $.`);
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
      await onSaved(`${m.market} : frais enregistrés. Les courses déjà réservées gardent leurs anciens frais.`);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Frais TransPo</h2>
      <p className="sub" style={{ marginBottom: 12 }}>Pris sur la part du chauffeur, calculés sur le prix avant taxes. Le client ne les paie jamais. Version {m.version}.</p>
      {m.platform_fee.placeholder ? <div className="banner danger">Valeurs provisoires : fixez-les avant les vrais paiements.</div> : null}
      <div className="row">{field("taxiRate", "Taxi : % du tarif avant taxes")}{field("taxiFlat", "Taxi : montant fixe par course ($)")}</div>
      <div className="row">{field("parcelRate", "Livraison : % du prix avant taxes")}{field("parcelFlat", "Livraison : montant fixe par livraison ($)")}</div>
      {errors.length ? errors.map((e) => <p key={e} className="err">{e}</p>) : (
        <p className="sub" style={{ margin: "0 0 12px" }}>Exemple sur une course de 20,00 $ avant taxes : taxi {$(example(fees.taxi))}, livraison {$(example(fees.parcel))} pour TransPo.</p>
      )}
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>Enregistrer</button><button className="secondary" onClick={() => setF(init)}>Annuler</button></div>
        </>
      ) : null}
    </div>
  );
}

function BrandCard({ m, onSaved, onError }: CardProps) {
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
  const errors = brandErrors(brand);
  const dirty = JSON.stringify(b) !== JSON.stringify(init);
  const text = (k: "name" | "tagline_fr" | "tagline_en" | "logo_url" | "color", label: string, ph?: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={`${m.market}-${k}`}>{label}</label>
      <input id={`${m.market}-${k}`} value={b[k]} placeholder={ph} onChange={(e) => setB({ ...b, [k]: e.target.value })} /></div>
  );
  async function save() {
    setBusy(true);
    try {
      await patch(m, { brand, receipt: { show_operator: b.show_operator }, reason: reason || undefined });
      await onSaved(`${m.market} : marque enregistrée. Les applications l’affichent au prochain chargement.`);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Marque affichée aux clients</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        Aperçu : {brand.color ? <span className="swatch" style={{ background: brand.color }} /> : null}<strong>{brand.name || "—"}</strong>
        {brand.powered_by && brand.name !== "TransPo" ? " · Propulsé par TransPo" : ""}{brand.tagline_fr ? ` · « ${brand.tagline_fr} »` : ""}
      </p>
      <div className="row">{text("name", "Nom")}{text("color", "Couleur", "#F2B705")}</div>
      <div className="row">{text("tagline_fr", "Slogan (français)")}{text("tagline_en", "Slogan (anglais)")}</div>
      <div className="row">{text("logo_url", "Logo (adresse https, vide = initiales)", "https://…")}</div>
      <div className="row" style={{ marginBottom: 12 }}>
        <label><input type="checkbox" checked={b.powered_by} onChange={(e) => setB({ ...b, powered_by: e.target.checked })} /> Afficher « Propulsé par TransPo »</label>
        <label><input type="checkbox" checked={b.show_operator} onChange={(e) => setB({ ...b, show_operator: e.target.checked })} /> Imprimer l’exploitant sur les reçus</label>
      </div>
      {errors.map((e) => <p key={e} className="err">{e}</p>)}
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>Enregistrer</button><button className="secondary" onClick={() => setB(init)}>Annuler</button></div>
        </>
      ) : null}
    </div>
  );
}

function OperatorCard({ m, onSaved, onError }: CardProps) {
  const o = m.operator!;
  const init = {
    legal_name: o.legal_name, display_name: o.display_name, gst_hst_number: o.gst_hst_number ?? "", qst_number: o.qst_number ?? "",
    neq: o.neq ?? "", ctq_number: o.ctq_number ?? "",
  };
  const [v, setV] = useState(init);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const errors = [
    ...(!v.legal_name.trim() ? ["Raison sociale requise."] : []),
    ...(v.gst_hst_number && !/^\d{9}\s?RT\s?\d{4}$/i.test(v.gst_hst_number) ? ["No TPS : 123456789RT0001."] : []),
    ...(v.qst_number && !/^\d{10}\s?TQ\s?\d{4}$/i.test(v.qst_number) ? ["No TVQ : 1234567890TQ0001."] : []),
    ...(v.neq && !/^\d{10}$/.test(v.neq) ? ["NEQ : 10 chiffres."] : []),
  ];
  const dirty = JSON.stringify(v) !== JSON.stringify(init);
  const text = (k: keyof typeof v, label: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={`${o.code}-${k}`}>{label}</label>
      <input id={`${o.code}-${k}`} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
  );
  async function save() {
    setBusy(true);
    try {
      await adminClient().admin.updateOperator(o.code, { ...v, reason: reason || undefined });
      await onSaved(`${o.display_name} : coordonnées enregistrées.`);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Exploitant : {o.display_name}</h2>
      <div className="row">{text("legal_name", "Raison sociale")}{text("display_name", "Nom affiché")}</div>
      <div className="row">{text("gst_hst_number", "No TPS")}{text("qst_number", "No TVQ")}</div>
      <div className="row">{text("neq", "NEQ")}{text("ctq_number", "No CTQ (imprimé sur les reçus)")}</div>
      {errors.map((e) => <p key={e} className="err">{e}</p>)}
      {dirty ? (
        <>
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>Enregistrer</button><button className="secondary" onClick={() => setV(init)}>Annuler</button></div>
        </>
      ) : null}
    </div>
  );
}

const PERIOD: Record<string, string> = { day: "Jour", night: "Nuit", all_day: "Toute la journée" };

function TariffsCard({ rows, onSaved, onError }: { rows: TariffRow[]; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const [editing, setEditing] = useState<string>();
  const [v, setV] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const row = rows.find((r) => r.id === editing);
  const edit: TariffEdit | null = useMemo(() => (row ? {
    base_fare_cents: cents(v.base ?? ""), per_km_cents: Math.round(num(v.km ?? "") * 10000) / 100, per_min_wait_cents: Math.round(num(v.wait ?? "") * 10000) / 100,
    min_fare_cents: cents(v.min ?? ""), multiplier: num(v.mult ?? ""), max_surge_multiplier: num(v.surge ?? ""),
  } : null), [row, v]);
  const errors = row && edit ? tariffEditErrors(row.service_type, edit) : [];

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
      await onSaved(`${row.jurisdiction_code} ${row.service_type === "taxi" ? "taxi" : "livraison"} (${PERIOD[row.period]}) : nouveau tarif en vigueur dès maintenant.`);
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  const input = (k: string, label: string, disabled = false) => (
    <div className="field"><label>{label}</label><input type="number" step="0.01" value={v[k] ?? ""} disabled={disabled} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>
  );
  return (
    <div className="card">
      <h2>Tarifs (estimations taxi et prix des livraisons)</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        Taxi : le tarif du compteur, fixé par la CTQ au Québec ; changez-le seulement quand la CTQ le change. Pas de tarification dynamique pour les taxis.
        Livraison : prix minimum, prix par km et plafond du multiplicateur de demande.
      </p>
      <table>
        <thead><tr><th>Territoire</th><th>Service</th><th>Période</th><th>Prise en charge</th><th>/km</th><th>/min attente</th><th>Minimum</th><th>Demande max</th><th>v</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={r.id === editing ? "selected" : undefined}>
              <td>{r.jurisdiction_code}</td>
              <td><span className={`pill ${r.service_type}`}>{r.service_type === "taxi" ? "taxi" : "livraison"}</span></td>
              <td>{PERIOD[r.period] ?? r.period} ({r.window_start}–{r.window_end}){r.multiplier !== 1 ? ` ×${r.multiplier}` : ""}</td>
              <td>{$(r.base_fare_cents)}</td><td>{$(r.per_km_cents)}</td><td>{$(r.per_min_wait_cents)}</td><td>{$(r.min_fare_cents ?? 0)}</td>
              <td>{r.max_surge_multiplier.toFixed(1)}×</td><td>{r.version}</td>
              <td><button className="secondary" onClick={() => start(r)}>Modifier</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {row ? (
        <div style={{ marginTop: 16 }}>
          <h3>{row.jurisdiction_code} · {row.service_type === "taxi" ? "taxi" : "livraison"} · {PERIOD[row.period]}{row.taxes_included ? " (taxes incluses)" : ""}</h3>
          <div className="row">
            {input("base", "Prise en charge ($)")}{input("km", "Par km ($)")}{input("wait", "Attente par min ($)")}{input("min", "Prix minimum ($)")}
            {input("mult", "Multiplicateur période", row.service_type === "taxi")}{input("surge", "Demande max (×)", row.service_type === "taxi")}
          </div>
          {errors.map((e) => <p key={e} className="err">{e}</p>)}
          <Reason value={reason} onChange={setReason} />
          <div className="row"><button onClick={save} disabled={busy || errors.length > 0}>Enregistrer une nouvelle version</button><button className="secondary" onClick={() => setEditing(undefined)}>Annuler</button></div>
        </div>
      ) : null}
    </div>
  );
}

function NewMarketCard({ data, onSaved, onError }: { data: AdminMarkets; onSaved: (msg: string) => Promise<void>; onError: (e: unknown) => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  if (!data.available_jurisdictions.length) return null;
  async function create() {
    setBusy(true);
    try {
      await adminClient().admin.createMarket(code);
      await onSaved(`Marché ${code} créé avec la marque TransPo et les frais par défaut (${pct(data.default_fee_rate)}). Réglez-le ci-dessus.`);
      setCode("");
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Ajouter un marché</h2>
      <p className="sub" style={{ marginBottom: 12 }}>
        Ailleurs que dans les marchés ci-dessus : marque TransPo, frais {pct(data.default_fee_rate)} (PLATFORM_FEE_RATE), TPS/TVQ selon le serveur.
        Créez un marché pour régler un territoire séparément.
      </p>
      <div className="row">
        <div className="field"><label>Territoire</label>
          <select value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">Choisir…</option>
            {data.available_jurisdictions.map((j) => <option key={j.code} value={j.code}>{j.name} ({j.code})</option>)}
          </select></div>
        <button onClick={create} disabled={!code || busy}>Créer</button>
      </div>
    </div>
  );
}

function HistoryCard({ changes }: { changes: SettingsChange[] }) {
  return (
    <div className="card">
      <h2>Historique des modifications</h2>
      <table>
        <thead><tr><th>Quand</th><th>Qui</th><th>Quoi</th><th>Avant</th><th>Après</th><th>Raison</th></tr></thead>
        <tbody>
          {changes.map((c) => (
            <tr key={c.id}>
              <td>{new Date(c.changed_at).toLocaleString("fr-CA", { dateStyle: "short", timeStyle: "short" })}</td>
              <td>{c.changed_by_name ?? "—"}</td>
              <td>{AREA[c.area]} · {c.area === "driver_tax" ? c.target.slice(0, 8) : c.target}</td>
              <td>{describe(c.before)}</td>
              <td><strong>{describe(c.after)}</strong></td>
              <td>{c.reason ?? ""}</td>
            </tr>
          ))}
          {changes.length === 0 ? <tr><td colSpan={6}>Aucune modification pour l’instant.</td></tr> : null}
        </tbody>
      </table>
    </div>
  );
}
