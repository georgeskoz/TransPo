"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiError, errorText } from "@transpo/client";
import { LangPill, useLang } from "../i18n";
import { DEMO_MODE } from "../../demo/mode";
import { adminClient } from "../api";

/**
 * Staff sign in with the username (or email) and password a super admin gave them. No codes and no "forgot password":
 * a super admin sets a new temporary password from the Staff page. A temporary password leads to /password.
 */
function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const { lang, t: all } = useLang();
  const t = all.login;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function explain(e: unknown): string {
    if (!(e instanceof ApiError)) return t.errors.network!;
    const retry = typeof e.body?.retry_after === "number" ? e.body.retry_after : 900;
    if (e.code === "account_locked") return t.locked(Math.ceil(retry / 60));
    if (e.code === "too_many_attempts") return t.tooMany(Math.ceil(retry / 60));
    return t.errors[e.code] ?? (e.status >= 500 ? t.errors.network! : errorText(e, lang));
  }

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(undefined);
    try {
      const s = await adminClient().auth.staffSignIn(email.trim(), password);
      const target = next?.startsWith("/") && !next.startsWith("//") ? next : "/";
      router.replace(s.user.must_change_password ? `/password?next=${encodeURIComponent(target)}` : target);
    } catch (err) {
      setError(explain(err)); setPassword("");
    } finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <section className="auth-band">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 18 }}>TransPo</strong>
          <LangPill dark />
        </div>
        <div className="hero">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/transpo-mark.png" alt="" width={84} height={84} />
          <h2>{t.bandTitle}</h2>
          <p>{t.bandSub}</p>
        </div>
        <div className="foot">{t.bandFoot}<br />{all.shell.builtBy}</div>
      </section>
      <section className="auth-sheet">
        <div className="card login">
          <h1>{t.title}</h1>
          <p className="sub">{t.sub}</p>
          {DEMO_MODE ? <div className="soft-note">{t.demo}</div> : null}
          {error ? <div className="banner danger" role="alert">{error}</div> : null}
          <form onSubmit={signIn}>
            <label htmlFor="email">{t.email}</label>
            <input id="email" type="text" autoCapitalize="none" spellCheck={false} autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            <label htmlFor="password">{t.password}</label>
            <div className="row" style={{ flexWrap: "nowrap", alignItems: "stretch", gap: 8, marginBottom: 14 }}>
              <input id="password" type={show ? "text" : "password"} autoComplete="current-password" required value={password}
                onChange={(e) => setPassword(e.target.value)} style={{ flex: 1, marginBottom: 0 }} />
              <button type="button" className="secondary" onClick={() => setShow(!show)} aria-pressed={show}>{show ? t.hide : t.show}</button>
            </div>
            <button type="submit" disabled={busy || !email.trim() || !password}>{busy ? t.checking : t.signIn}</button>
            <p className="sub" style={{ marginTop: 18, marginBottom: 0, fontSize: 14 }}>{t.forgot}</p>
          </form>
        </div>
      </section>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
