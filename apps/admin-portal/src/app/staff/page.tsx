"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, type StaffMember, type StaffRole } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

const ROLES: StaffRole[] = ["reviewer", "dispatcher", "finance", "admin", "super_admin"];

/**
 * Who can open the portal. Super admins add someone (name, username, optional email, role, temporary password), change
 * a role, give a new temporary password, or remove access. Everyone else can only look.
 */
export default function StaffPage() {
  const { lang, t } = useLang();
  const x = t.staff;
  const [rows, setRows] = useState<StaffMember[]>();
  const [me, setMe] = useState<{ id: string; role: StaffRole | null }>();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<StaffRole>("reviewer");
  const [notice, setNotice] = useState<string>();
  const [temp, setTemp] = useState<{ who: string; username: string | null; password: string }>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(tag(lang)) : x.never);
  const canManage = me?.role === "super_admin";

  const load = useCallback(() => {
    adminClient().admin.staff().then(setRows).catch((e) => setError(errorText(e, lang)));
  }, [lang]);
  useEffect(() => {
    load();
    adminClient().auth.restore().then((s) => s && setMe({ id: s.user.id, role: s.user.staff_role })).catch(() => undefined);
  }, [load]);

  async function act(f: () => Promise<string>) {
    setBusy(true); setTemp(undefined); setCopied(false);
    try { setNotice(await f()); load(); } catch (e) { setNotice(t.common.error(errorText(e, lang))); } finally { setBusy(false); }
  }
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const r = await adminClient().admin.addStaff(username.trim(), role, {
        ...(name.trim() ? { full_name: name.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}), ...(password ? { password } : {}),
      });
      const who = name.trim() || r.username || username.trim();
      setEmail(""); setName(""); setPassword(""); setUsername("");
      if (r.temporary_password) setTemp({ who, username: r.username ?? null, password: r.temporary_password });
      return x.added(r.username ?? who);
    });
  };
  const label = (s: StaffMember) => s.username ?? s.email ?? s.full_name ?? "";
  const change = (s: StaffMember, r: StaffRole) => act(async () => { await adminClient().admin.updateStaff(s.user_id, { staff_role: r }); return x.roleChanged(label(s)); });
  const reset = (s: StaffMember) => {
    if (!window.confirm(x.confirmReset(label(s)))) return;
    void act(async () => {
      const r = await adminClient().admin.resetStaffPassword(s.user_id);
      if (r.temporary_password) setTemp({ who: s.full_name ?? label(s), username: s.username ?? null, password: r.temporary_password });
      return x.resetDone(label(s));
    });
  };
  const remove = (s: StaffMember) => {
    if (!window.confirm(x.confirmRemove(label(s)))) return;
    void act(async () => { await adminClient().admin.removeStaff(s.user_id); return x.removed(label(s)); });
  };
  const pwState = (s: StaffMember) => (s.locked ? x.pw.locked : s.has_password === false ? x.pw.none : s.must_change_password ? x.pw.temp : x.pw.set);

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">{x.intro}</p>
      <p className="sub" style={{ fontSize: 14 }}>{x.rolesHelp}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      {temp ? (
        <div className="card" role="status" style={{ borderLeft: "4px solid #2563eb" }}>
          <strong>{x.tempTitle(temp.who)}</strong>
          {temp.username ? <p style={{ margin: "6px 0 0" }}>{x.tempLogin(temp.username)}</p> : null}
          <p style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 22, letterSpacing: 1, margin: "10px 0" }}>{temp.password}</p>
          <p className="sub" style={{ fontSize: 14 }}>{x.tempHint}</p>
          <div className="row">
            <button type="button" onClick={() => navigator.clipboard?.writeText(temp.password).then(() => setCopied(true))}>{copied ? x.copied : x.copy}</button>
            <button type="button" className="secondary" onClick={() => { setTemp(undefined); setCopied(false); }}>{x.hide}</button>
          </div>
        </div>
      ) : null}
      {canManage ? (
        <form className="card row" onSubmit={add} style={{ alignItems: "flex-end" }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label htmlFor="name">{x.name}</label>
            <input id="name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: "100%" }} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label htmlFor="username">{x.username}</label>
            <input id="username" type="text" required autoCapitalize="none" spellCheck={false} autoComplete="off" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,39}"
              title={x.usernameHint} value={username} onChange={(e) => setUsername(e.target.value)} style={{ width: "100%" }} />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label htmlFor="email">{x.email}</label>
            <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: "100%" }} />
          </div>
          <div>
            <label htmlFor="role">{x.role}</label>
            <select id="role" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
              {ROLES.map((r) => <option key={r} value={r}>{x.roles[r]}</option>)}
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 200 }}>
            <label htmlFor="password">{x.password}</label>
            <input id="password" type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: "100%" }} aria-describedby="pw-hint" />
          </div>
          <button type="submit" disabled={busy || username.trim().length < 3 || (password.length > 0 && password.length < 12)}>{x.add}</button>
          <p id="pw-hint" className="sub" style={{ flexBasis: "100%", fontSize: 14, margin: 0 }}>{x.usernameHint} {x.passwordHint}</p>
        </form>
      ) : me ? <div className="soft-note">{x.superOnly}</div> : null}
      <div className="card">
        <table>
          <thead><tr><th>{x.cols.who}</th><th>{x.cols.username}</th><th>{x.cols.role}</th><th>{x.cols.password}</th><th>{x.cols.since}</th><th>{x.cols.seen}</th><th></th></tr></thead>
          <tbody>
            {(rows ?? []).map((s) => (
              <tr key={s.user_id}>
                <td>{s.full_name ?? s.email}{s.user_id === me?.id ? <span className="sub"> ({x.you})</span> : null}{s.email ? <><br /><span className="sub">{s.email}</span></> : null}</td>
                <td>{s.username ?? "—"}</td>
                <td>
                  {canManage && s.user_id !== me?.id ? (
                    <select aria-label={x.role} value={s.staff_role} disabled={busy} onChange={(e) => change(s, e.target.value as StaffRole)}>
                      {ROLES.map((r) => <option key={r} value={r}>{x.roles[r]}</option>)}
                    </select>
                  ) : x.roles[s.staff_role]}
                </td>
                <td>{s.locked ? <span className="pill">{pwState(s)}</span> : pwState(s)}</td>
                <td>{date(s.created_at)}</td>
                <td>{date(s.last_seen_at)}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {canManage && s.user_id !== me?.id ? (
                    <>
                      <button className="secondary" disabled={busy} onClick={() => reset(s)}>{x.reset}</button>{" "}
                      <button className="danger" disabled={busy} onClick={() => remove(s)}>{x.remove}</button>
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
            {!rows && !error ? <tr><td colSpan={7}>{t.common.loading}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
