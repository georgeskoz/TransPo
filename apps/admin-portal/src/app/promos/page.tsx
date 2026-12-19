"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, money, type AdminPromo, type AdminPromoBatch, type PromoBatchInput, type PromoInput } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";
import { useStaffRole } from "../auth-guard";

/**
 * Promo codes (Mr. Kozah 2026-12-18): riders type a code at booking. TransPo pays the discount out
 * of its fee, so it is never more than TransPo's fee on the ride and the driver's pay doesn't change.
 * Admins create and turn codes off; finance reads uses and the total given.
 * Batches (2026-12-19): many random unique single-use codes with one discount, downloaded as CSV to
 * email one code per person. "Random code" makes one unique code on the spot.
 */

/** Saves text as a file in the browser. */
function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvName = (name: string) => `promo-${name.replace(/[^\w-]+/g, "-").toLowerCase()}.csv`;
export default function PromosPage() {
  const { lang, t } = useLang();
  const x = t.promos;
  const role = useStaffRole();
  const canEdit = role === "admin" || role === "super_admin";
  const [rows, setRows] = useState<AdminPromo[]>();
  const [batches, setBatches] = useState<AdminPromoBatch[]>([]);
  const [notice, setNotice] = useState<{ tone: "" | "danger"; text: string }>();
  const [busy, setBusy] = useState(false);
  const $ = (c: number) => money(c, lang);
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(lang === "fr" ? "fr-CA" : "en-CA") : "…");

  const load = useCallback(() => {
    adminClient().admin.promos.list().then((r) => { setRows(r.promos); setBatches(r.batches ?? []); }).catch((e) => setNotice({ tone: "danger", text: errorText(e, lang) }));
  }, [lang]);
  useEffect(load, [load]);

  async function run(f: () => Promise<string>) {
    setBusy(true); setNotice(undefined);
    try { setNotice({ tone: "", text: await f() }); load(); } catch (e) { setNotice({ tone: "danger", text: errorText(e, lang) }); } finally { setBusy(false); }
  }

  const valueText = (p: Pick<AdminPromo, "kind" | "value" | "max_discount_cents">) => (p.kind === "percent" ? `${p.value} %` : $(p.value)) + (p.max_discount_cents ? ` (max ${$(p.max_discount_cents)})` : "");

  return (
    <>
      <h1>{t.nav.promos}</h1>
      <p className="sub">{x.intro}</p>
      {notice ? <div className={`banner ${notice.tone}`.trim()}>{notice.text}</div> : null}
      {canEdit ? (
        <NewPromo busy={busy}
          onCreate={(b) => run(async () => { const p = await adminClient().admin.promos.create(b); return b.code ? x.created : x.createdRandom(p.code); })}
          onBatch={(b) => run(async () => {
            const r = await adminClient().admin.promos.createBatch(b);
            download(csvName(b.name), await adminClient().admin.promos.batchCsv(r.batch.id));
            return x.batchCreated(r.codes.length);
          })} />
      ) : null}
      {batches.length ? (
        <div className="card">
          <h2>{x.batches}</h2>
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{x.batchName}</th><th>{x.value.split(" (")[0]}</th><th>{x.service}</th><th>{x.valid}</th><th>{x.usedCodes}</th><th>{x.given}</th><th /></tr></thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td><strong>{b.name}</strong> {b.active ? null : <span className="pill">{x.inactive}</span>}
                      <div className="sub">{b.prefix ? `${b.prefix}-…` : ""} {day(b.created_at)}</div>{b.description ? <div className="sub">{b.description}</div> : null}</td>
                    <td>{valueText(b)}</td>
                    <td>{b.service_type === "taxi" ? x.taxi : b.service_type === "parcel" ? x.parcel : x.any}</td>
                    <td>{!b.starts_at && !b.ends_at ? x.always : `${day(b.starts_at)} → ${day(b.ends_at)}`}</td>
                    <td>{b.used_codes} / {b.size}</td>
                    <td>{$(b.given_cents)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button className="secondary" disabled={busy}
                        onClick={() => run(async () => { download(csvName(b.name), await adminClient().admin.promos.batchCsv(b.id)); return x.downloaded; })}>CSV</button>{" "}
                      {canEdit ? (
                        <button className="secondary" disabled={busy}
                          onClick={() => run(async () => { await adminClient().admin.promos.updateBatch(b.id, { active: !b.active }); return x.saved; })}>
                          {b.active ? x.disable : x.enable}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      <div className="card">
        <h2>{t.nav.promos}</h2>
        {!rows ? <p>{t.common.loading}</p> : !rows.length ? <p className="sub">{x.none}</p> : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{x.code.split(" (")[0]}</th><th>{x.value.split(" (")[0]}</th><th>{x.service}</th><th>{x.valid}</th><th>{x.uses}</th><th>{x.given}</th><th /></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td><strong>{p.code}</strong> {p.active ? null : <span className="pill">{x.inactive}</span>}{p.description ? <div className="sub">{p.description}</div> : null}</td>
                    <td>{valueText(p)}</td>
                    <td>{p.service_type === "taxi" ? x.taxi : p.service_type === "parcel" ? x.parcel : x.any}</td>
                    <td>{!p.starts_at && !p.ends_at ? x.always : `${day(p.starts_at)} → ${day(p.ends_at)}`}</td>
                    <td>{p.uses}{p.max_uses ? ` / ${p.max_uses}` : ""} <span className="sub">({x.perRider} {p.per_rider_limit})</span></td>
                    <td>{$(p.given_cents)}</td>
                    <td>{canEdit ? (
                      <button className="secondary" disabled={busy}
                        onClick={() => run(async () => { await adminClient().admin.promos.update(p.id, { active: !p.active }); return x.saved; })}>
                        {p.active ? x.disable : x.enable}
                      </button>
                    ) : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="sub">{x.capNote}</p>
      </div>
    </>
  );
}

function NewPromo({ busy, onCreate, onBatch }: { busy: boolean; onCreate: (b: PromoInput) => void; onBatch: (b: PromoBatchInput) => void }) {
  const { t } = useLang();
  const x = t.promos;
  const [mode, setMode] = useState<"one" | "batch">("one");
  const [f, setF] = useState({ code: "", description: "", kind: "percent" as "percent" | "amount", value: "", max: "", service: "", starts: "", ends: "", maxUses: "", perRider: "1", name: "", count: "100", prefix: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const num = (s: string) => Number(s.replace(",", "."));
  const cents = (s: string) => (s.trim() ? Math.round(num(s) * 100) : null);
  const value = f.kind === "percent" ? Math.round(num(f.value)) : cents(f.value) ?? 0;
  const valueOk = value > 0 && (f.kind !== "percent" || value <= 100);
  const ok = /^[A-Za-z0-9_-]{3,20}$/.test(f.code.trim()) && valueOk;
  const count = Math.round(num(f.count));
  const batchOk = valueOk && f.name.trim().length > 0 && count >= 1 && count <= 5000 && /^[A-Za-z0-9]{0,8}$/.test(f.prefix.trim());
  // Dates from the date picker are local days: start at 00:00, end at the end of the day.
  const iso = (d: string, end: boolean) => (d ? new Date(`${d}T${end ? "23:59:59" : "00:00:00"}`).toISOString() : null);
  const setup = () => ({
    description: f.description.trim() || null, kind: f.kind, value,
    max_discount_cents: cents(f.max), service_type: (f.service || null) as PromoInput["service_type"],
    starts_at: iso(f.starts, false), ends_at: iso(f.ends, true),
    max_uses: f.maxUses.trim() ? Math.round(num(f.maxUses)) : null, per_rider_limit: Math.max(1, Math.round(num(f.perRider) || 1)),
  });
  return (
    <div className="card">
      <h2>{x.newTitle}</h2>
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        <button className={mode === "one" ? "" : "secondary"} onClick={() => setMode("one")}>{x.modeOne}</button>
        <button className={mode === "batch" ? "" : "secondary"} onClick={() => setMode("batch")}>{x.modeBatch}</button>
      </div>
      <p className="sub">{mode === "one" ? x.oneHint : x.batchHint}</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        {mode === "one" ? (
          <label>{x.code}<br /><input value={f.code} onChange={set("code")} style={{ textTransform: "uppercase" }} /></label>
        ) : (
          <>
            <label>{x.batchName}<br /><input value={f.name} onChange={set("name")} placeholder={x.batchNameHint} /></label>
            <label>{x.count}<br /><input inputMode="numeric" value={f.count} onChange={set("count")} style={{ width: 90 }} /></label>
            <label>{x.prefix}<br /><input value={f.prefix} onChange={set("prefix")} maxLength={8} style={{ textTransform: "uppercase", width: 110 }} /></label>
          </>
        )}
        <label>{x.description}<br /><input value={f.description} onChange={set("description")} /></label>
        <label>{x.kind}<br />
          <select value={f.kind} onChange={set("kind")}><option value="percent">{x.percent}</option><option value="amount">{x.amount}</option></select>
        </label>
        <label>{x.value}<br /><input inputMode="decimal" value={f.value} onChange={set("value")} placeholder={f.kind === "percent" ? "10" : "5.00"} /></label>
        <label>{x.maxDiscount}<br /><input inputMode="decimal" value={f.max} onChange={set("max")} /></label>
        <label>{x.service}<br />
          <select value={f.service} onChange={set("service")}><option value="">{x.any}</option><option value="taxi">{x.taxi}</option><option value="parcel">{x.parcel}</option></select>
        </label>
        <label>{x.startsAt}<br /><input type="date" value={f.starts} onChange={set("starts")} /></label>
        <label>{x.endsAt}<br /><input type="date" value={f.ends} onChange={set("ends")} /></label>
        <label>{mode === "one" ? x.maxUses : x.usesPerCode}<br /><input inputMode="numeric" value={f.maxUses} onChange={set("maxUses")} placeholder={mode === "batch" ? "1" : ""} /></label>
        <label>{x.perRider}<br /><input inputMode="numeric" value={f.perRider} onChange={set("perRider")} style={{ width: 70 }} /></label>
        {mode === "one" ? (
          <>
            <button disabled={busy || !ok} onClick={() => onCreate({ code: f.code.trim().toUpperCase(), ...setup() })}>{x.create}</button>
            <button className="secondary" disabled={busy || !valueOk} onClick={() => onCreate(setup())}>{x.random}</button>
          </>
        ) : (
          <button disabled={busy || !batchOk} onClick={() => onBatch({ name: f.name.trim(), count, prefix: f.prefix.trim().toUpperCase() || undefined, ...setup() })}>
            {x.makeBatch(count > 0 ? count : 0)}
          </button>
        )}
      </div>
    </div>
  );
}
