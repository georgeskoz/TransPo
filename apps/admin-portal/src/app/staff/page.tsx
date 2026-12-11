"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, type StaffMember } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

/** Who can open the portal: add someone by work email, change their role, remove them. */
export default function StaffPage() {
  const { lang, t } = useLang();
  const x = t.staff;
  const [rows, setRows] = useState<StaffMember[]>();
  const [me, setMe] = useState<string>();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "reviewer">("reviewer");
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(tag(lang)) : x.never);

  const load = useCallback(() => {
    adminClient().admin.staff().then(setRows).catch((e) => setError(errorText(e, lang)));
  }, [lang]);
  useEffect(() => {
    load();
    adminClient().auth.restore().then((s) => setMe(s?.user.id)).catch(() => undefined);
  }, [load]);

  async function act(f: () => Promise<string>) {
    setBusy(true);
    try { setNotice(await f()); load(); } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => { const r = await adminClient().admin.addStaff(email.trim(), role); setEmail(""); return x.added(r.email); });
  };
  const change = (s: StaffMember, r: "admin" | "reviewer") => act(async () => { await adminClient().admin.addStaff(s.email ?? "", r); return x.added(s.email ?? ""); });
  const remove = (s: StaffMember) => {
    if (!window.confirm(x.confirmRemove(s.email ?? ""))) return;
    void act(async () => { await adminClient().admin.removeStaff(s.user_id); return x.removed(s.email ?? ""); });
  };

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      <form className="card row" onSubmit={add}>
        <div style={{ flex: 1 }}>
          <label htmlFor="email">{x.email}</label>
          <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: "100%" }} />
        </div>
        <div>
          <label htmlFor="role">{x.role}</label>
          <select id="role" value={role} onChange={(e) => setRole(e.target.value as "admin" | "reviewer")}>
            <option value="reviewer">{x.roles.reviewer}</option><option value="admin">{x.roles.admin}</option>
          </select>
        </div>
        <button type="submit" disabled={busy || !email.trim()}>{x.add}</button>
      </form>
      <div className="card">
        <table>
          <thead><tr><th>{x.cols.who}</th><th>{x.cols.role}</th><th>{x.cols.since}</th><th>{x.cols.seen}</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map((s) => (
              <tr key={s.user_id}>
                <td>{s.full_name ?? s.email}{s.user_id === me ? <span className="sub"> ({x.you})</span> : null}<br /><span className="sub">{s.email}</span></td>
                <td>
                  <select aria-label={x.role} value={s.staff_role} disabled={busy || s.user_id === me} onChange={(e) => change(s, e.target.value as "admin" | "reviewer")}>
                    <option value="reviewer">{x.roles.reviewer}</option><option value="admin">{x.roles.admin}</option>
                  </select>
                </td>
                <td>{date(s.created_at)}</td>
                <td>{date(s.last_seen_at)}</td>
                <td style={{ textAlign: "right" }}>{s.user_id !== me ? <button className="danger" disabled={busy} onClick={() => remove(s)}>{x.remove}</button> : null}</td>
              </tr>
            ))}
            {!rows && !error ? <tr><td colSpan={5}>{t.common.loading}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
