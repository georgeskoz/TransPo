"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, money, type AdminMarket, type PlatformFeeReport } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";


function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * TransPo's fee per market (Pro Taxi in Quebec, TransPo elsewhere) and what it brought in.
 * The fee is taken from the driver's share of each paid trip; riders never pay it.
 */
export default function FeesPage() {
  const { lang, t } = useLang();
  const x = t.fees;
  const $ = (c: number) => money(c, lang);
  const pct = (r: number) => `${(r * 100).toLocaleString(tag(lang), { maximumFractionDigits: 2 })}${lang === "en" ? "" : " "}%`;
  const rule = (r: { rate: number; flat_cents: number }) => (r.flat_cents ? `${pct(r.rate)} + ${$(r.flat_cents)}` : pct(r.rate));
  const SERVICE: Record<string, string> = { taxi: t.common.taxi, parcel: t.common.parcel };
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
    } catch (e) { setError(errorText(e, lang)); }
  }, [period, lang]);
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
      setNotice(x.saved(edit.market!));
      setEdit({});
      await load();
    } catch (e) { setNotice(t.common.error(errorText(e, lang))); }
  }

  const field = (k: string, label: string) => (
    <div className="field" style={{ flex: 1 }}><label htmlFor={k}>{label}</label>
      <input id={k} inputMode="decimal" value={edit[k] ?? ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></div>
  );

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">
        {x.intro(pct(defaultRate))} <a href="/settings">{t.nav.settings}</a>.
      </p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      {markets?.map((m) => (
        <div className="card" key={m.id}>
          <h2>{m.brand.name} · {m.jurisdiction_name} ({m.market})</h2>
          {m.platform_fee.placeholder ? (
            <div className="banner danger">{x.placeholder(m.operator?.display_name ?? x.theOperator)}</div>
          ) : null}
          <p>
            {x.shown} <strong>{m.brand.name}</strong>{m.brand.powered_by ? ` · ${x.poweredBy}` : ""}
            {(lang === "en" ? m.brand.tagline_en : m.brand.tagline_fr) ? ` · ${t.drivers.quoted((lang === "en" ? m.brand.tagline_en : m.brand.tagline_fr)!)}` : ""}<br />
            {x.operator} {m.operator ? `${m.operator.legal_name}${m.operator.ctq_number ? ` (CTQ ${m.operator.ctq_number})` : x.noCtq}` : t.common.none}
            {m.receipt.show_operator ? x.onReceipts : ""}<br />
            {x.fee} {x.taxiWord} <strong>{rule(m.platform_fee.taxi)}</strong> · {x.parcelWord} <strong>{rule(m.platform_fee.parcel)}</strong> {x.version(m.version)}
          </p>
          {edit.market === m.market ? (
            <>
              <div className="row">{field("taxiRate", x.taxiRate)}{field("taxiFlat", x.taxiFlat)}</div>
              <div className="row">{field("parcelRate", x.parcelRate)}{field("parcelFlat", x.parcelFlat)}</div>
              <div className="row"><button onClick={save}>{t.common.save}</button><button className="secondary" onClick={() => setEdit({})}>{t.common.cancel}</button></div>
            </>
          ) : <button onClick={() => startEdit(m)}>{x.edit}</button>}
        </div>
      ))}

      <div className="card">
        <h2>{x.collected}</h2>
        <div className="row">
          <div><label htmlFor="period">{x.period}</label>
            <input id="period" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder={x.periodPlaceholder} /></div>
        </div>
        {report ? (
          <table>
            <thead><tr><th>{x.cols.market}</th><th>{x.cols.operator}</th><th>{x.cols.service}</th><th>{x.cols.trips}</th><th>{x.cols.charged}</th><th>{x.cols.refunded}</th><th>{x.cols.fee}</th><th>{x.cols.net}</th><th>{x.cols.paidOut}</th></tr></thead>
            <tbody>
              {report.summary.map((g) => (
                <tr key={`${g.market}${g.operator_code}${g.service_type}`}>
                  <td>{g.market}</td><td>{g.operator_name ?? g.operator_code ?? "—"}</td><td>{SERVICE[g.service_type]}</td><td>{g.trips}</td>
                  <td>{$(g.charged_cents)}</td><td>{$(g.refunded_cents)}</td><td>{$(g.fee_cents)}</td><td><strong>{$(g.fee_net_cents)}</strong></td><td>{$(g.paid_out_cents)}</td>
                </tr>
              ))}
              {report.summary.length === 0 ? <tr><td colSpan={9}>{x.emptyPeriod}</td></tr> : null}
            </tbody>
          </table>
        ) : null}
        {report ? <p className="sub">{x.total(report.total.trips, $(report.total.fee_net_cents))}</p> : null}
      </div>
    </>
  );
}
