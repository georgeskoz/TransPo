"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { errorText, money, type AdminBusinessAccount, type BusinessInvoice, type BusinessMember } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";
import { useStaffRole } from "../auth-guard";

/**
 * Business accounts (Mr. Kozah 2026-12-17): companies that order taxis for employees or customers,
 * billed monthly. Admins create accounts and link the rider-app accounts allowed to book; finance
 * reads the monthly invoice (CSV or print).
 */
export default function BusinessPage() {
  const { lang, t } = useLang();
  const x = t.business;
  const role = useStaffRole();
  const canEdit = role === "admin" || role === "super_admin";
  const [rows, setRows] = useState<AdminBusinessAccount[]>();
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "" | "danger"; text: string }>();
  const [busy, setBusy] = useState(false);
  const $ = (c: number) => money(c, lang);

  const load = useCallback(() => {
    adminClient().admin.business.list().then((r) => setRows(r.accounts)).catch((e) => setNotice({ tone: "danger", text: errorText(e, lang) }));
  }, [lang]);
  useEffect(load, [load]);

  async function run(f: () => Promise<string>) {
    setBusy(true); setNotice(undefined);
    try { setNotice({ tone: "", text: await f() }); load(); } catch (e) { setNotice({ tone: "danger", text: errorText(e, lang) }); } finally { setBusy(false); }
  }

  return (
    <>
      <h1>{t.nav.business}</h1>
      <p className="sub">{x.intro}</p>
      {notice ? <div className={`banner ${notice.tone}`.trim()}>{notice.text}</div> : null}
      {canEdit ? <NewAccount busy={busy} onCreate={(b) => run(async () => { await adminClient().admin.business.create(b); return x.created; })} /> : null}
      <div className="card">
        <h2>{t.nav.business}</h2>
        {!rows ? <p>{t.common.loading}</p> : !rows.length ? <p className="sub">{x.none}</p> : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{x.name}</th><th>{x.email}</th><th>{x.members}</th><th>{x.monthSpent}</th><th /></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td><strong>{a.name}</strong> {a.active ? null : <span className="pill">{x.inactive}</span>}</td>
                    <td>{a.billing_email}</td>
                    <td>{a.members ?? 0}</td>
                    <td>{$(a.month_spent_cents)}{a.monthly_limit_cents ? ` / ${$(a.monthly_limit_cents)}` : ""}</td>
                    <td><button className="secondary" onClick={() => setOpenId(openId === a.id ? null : a.id)}>{openId === a.id ? x.close : x.open}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {openId ? <Account key={openId} id={openId} canEdit={canEdit} busy={busy} run={run} /> : null}
    </>
  );
}

function NewAccount({ busy, onCreate }: { busy: boolean; onCreate: (b: { name: string; billing_email: string; billing_address?: string; gst_number?: string; qst_number?: string; monthly_limit_cents?: number | null; require_reference: boolean }) => void }) {
  const { t } = useLang();
  const x = t.business;
  const [f, setF] = useState({ name: "", email: "", address: "", gst: "", qst: "", limit: "", ref: false });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === "ref" ? e.target.checked : e.target.value });
  const limit = Number(f.limit.replace(",", "."));
  return (
    <div className="card">
      <h2>{x.newTitle}</h2>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input aria-label={x.name} placeholder={x.name} value={f.name} onChange={set("name")} />
        <input aria-label={x.email} placeholder={x.email} type="email" value={f.email} onChange={set("email")} />
        <input aria-label={x.address} placeholder={x.address} value={f.address} onChange={set("address")} />
        <input aria-label={x.gst} placeholder={x.gst} value={f.gst} onChange={set("gst")} />
        <input aria-label={x.qst} placeholder={x.qst} value={f.qst} onChange={set("qst")} />
        <input aria-label={x.limit} placeholder={x.limit} inputMode="decimal" value={f.limit} onChange={set("limit")} />
      </div>
      <label className="row" style={{ gap: 6, marginTop: 8 }}><input type="checkbox" checked={f.ref} onChange={set("ref")} /> {x.requireRef}</label>
      <button style={{ marginTop: 8 }} disabled={busy || !f.name.trim() || !f.email.trim()} onClick={() => {
        onCreate({
          name: f.name.trim(), billing_email: f.email.trim(), billing_address: f.address.trim() || undefined, gst_number: f.gst.trim() || undefined,
          qst_number: f.qst.trim() || undefined, monthly_limit_cents: limit > 0 ? Math.round(limit * 100) : null, require_reference: f.ref,
        });
        setF({ name: "", email: "", address: "", gst: "", qst: "", limit: "", ref: false });
      }}>{x.create}</button>
    </div>
  );
}

const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit" }).format(new Date());

function Account({ id, canEdit, busy, run }: { id: string; canEdit: boolean; busy: boolean; run: (f: () => Promise<string>) => Promise<void> }) {
  const { lang, t } = useLang();
  const x = t.business;
  const a = adminClient().admin.business;
  const [acct, setAcct] = useState<AdminBusinessAccount & { members_list: BusinessMember[] }>();
  const [who, setWho] = useState("");
  const [month, setMonth] = useState(thisMonth());
  const [inv, setInv] = useState<BusinessInvoice>();
  const [err, setErr] = useState<string>();
  const $ = (c: number) => money(c, lang);

  const load = useCallback(() => { a.get(id).then(setAcct).catch((e) => setErr(errorText(e, lang))); }, [id, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  useEffect(() => { setInv(undefined); a.invoice(id, month).then(setInv).catch((e) => setErr(errorText(e, lang))); }, [id, month, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  async function downloadCsv() {
    try {
      const text = await a.invoiceCsv(id, month);
      const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
      const link = document.createElement("a");
      link.href = url; link.download = `${(acct?.name ?? "invoice").replace(/[^\w-]+/g, "-")}-${month}.csv`; link.click();
      URL.revokeObjectURL(url);
    } catch (e) { setErr(errorText(e, lang)); }
  }
  const day = (s: string) => new Date(s).toLocaleDateString(tag(lang), { day: "numeric", month: "short" });

  if (!acct) return <div className="card"><p>{err ?? t.common.loading}</p></div>;
  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>{acct.name}</h2>
          {canEdit ? (
            <button className={acct.active ? "danger" : "secondary"} disabled={busy}
              onClick={() => void run(async () => { await a.update(id, { active: !acct.active }); load(); return x.saved; })}>
              {acct.active ? x.disable : x.enable}
            </button>
          ) : null}
        </div>
        <p className="sub">{acct.billing_email}{acct.billing_address ? ` · ${acct.billing_address}` : ""}{acct.gst_number ? ` · ${x.gst_} ${acct.gst_number}` : ""}{acct.qst_number ? ` · ${x.qst_} ${acct.qst_number}` : ""}</p>
        {err ? <div className="banner danger">{err}</div> : null}
        <h3>{x.members}</h3>
        {!acct.members_list.length ? <p className="sub">{x.noMembers}</p> : (
          <ul>
            {acct.members_list.map((m) => (
              <li key={m.user_id}>
                <strong>{m.full_name ?? m.phone ?? m.email}</strong> <span className="sub">{m.phone ?? ""} {m.email ?? ""}</span>{" "}
                {canEdit ? <button className="secondary" disabled={busy} onClick={() => void run(async () => { await a.removeMember(id, m.user_id); load(); return x.saved; })}>{x.remove}</button> : null}
              </li>
            ))}
          </ul>
        )}
        {canEdit ? (
          <div className="row" style={{ gap: 6 }}>
            <input aria-label={x.addMember} placeholder={x.addMember} value={who} onChange={(e) => setWho(e.target.value)} style={{ minWidth: 320 }} />
            <button disabled={busy || !who.trim()} onClick={() => void run(async () => {
              await a.addMember(id, who.includes("@") ? { email: who.trim() } : { phone: who.trim() });
              setWho(""); load(); return x.added;
            })}>{x.add}</button>
          </div>
        ) : null}
      </div>

      <div className="card print-area">
        <div className="card-head">
          <h2>{x.invoice} · {acct.name}</h2>
          <div className="row" style={{ gap: 6 }}>
            <input type="month" aria-label={x.month} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            <button className="secondary" onClick={() => void downloadCsv()}>{x.csv}</button>
            <button className="secondary" onClick={() => window.print()}>{x.print}</button>
          </div>
        </div>
        {!inv ? <p>{t.common.loading}</p> : !inv.lines.length ? <p className="sub">{x.noRides}</p> : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead><tr><th>{x.date}</th><th>{x.reference}</th><th>{x.passenger}</th><th>{x.route}</th><th>{x.fare}</th><th>{x.gst_}</th><th>{x.qst_}</th><th>{x.total}</th></tr></thead>
              <tbody>
                {inv.lines.map((l) => (
                  <tr key={l.trip_id}>
                    <td><Link href={`/trips?id=${l.trip_id}`}>{day(l.completed_at)}</Link></td>
                    <td>{l.reference ?? "—"}</td>
                    <td>{l.passenger ?? "—"}{l.booked_by && l.booked_by !== l.passenger ? <><br /><span className="sub">{x.bookedBy} {l.booked_by}</span></> : null}</td>
                    <td>{l.pickup_address ?? "—"} → {l.dropoff_address ?? "—"}</td>
                    <td>{$(l.fare_cents + l.fees_cents)}</td>
                    <td>{$(l.gst_cents + l.hst_cents)}</td>
                    <td>{$(l.qst_cents)}</td>
                    <td><strong>{$(l.total_cents)}</strong></td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={4}><strong>{x.totals}</strong> · {x.rides(inv.totals.rides)}</td>
                  <td>{$(inv.totals.fare_cents + inv.totals.fees_cents)}</td>
                  <td>{$(inv.totals.gst_cents + inv.totals.hst_cents)}</td>
                  <td>{$(inv.totals.qst_cents)}</td>
                  <td><strong>{$(inv.totals.total_cents)}</strong></td>
                </tr>
              </tbody>
            </table>
            <p className="sub">{x.driverShare}: {$(inv.totals.driver_share_cents)}</p>
          </div>
        )}
      </div>
    </>
  );
}
