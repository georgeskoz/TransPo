"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { errorText } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";

/** Choose your own portal password: required after a temporary one, open any time from the side menu. */
function PasswordForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const { lang, t: all } = useLang();
  const t = all.password;
  const [forced, setForced] = useState(false);
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);

  useEffect(() => {
    adminClient().auth.restore().then((s) => setForced(!!s?.user.must_change_password)).catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (pw !== again) { setError(t.mismatch); return; }
    setBusy(true); setError(undefined); setDone(false);
    try {
      await adminClient().auth.changeStaffPassword(current, pw);
      setCurrent(""); setPw(""); setAgain(""); setDone(true);
      if (forced) router.replace(next?.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) { setError(errorText(err, lang)); } finally { setBusy(false); }
  }

  return (
    <>
      <h1>{t.title}</h1>
      <p className="sub">{forced ? t.forced : t.intro}</p>
      {error ? <div className="banner danger" role="alert">{error}</div> : null}
      {done ? <div className="banner">{t.done}</div> : null}
      <form className="card" onSubmit={save} style={{ maxWidth: 460 }}>
        <label htmlFor="current">{forced ? t.currentTemp : t.current}</label>
        <input id="current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} style={{ width: "100%" }} />
        <label htmlFor="new">{t.next}</label>
        <input id="new" type="password" autoComplete="new-password" required minLength={12} value={pw} onChange={(e) => setPw(e.target.value)} style={{ width: "100%" }} aria-describedby="rules" />
        <label htmlFor="again">{t.confirm}</label>
        <input id="again" type="password" autoComplete="new-password" required minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} style={{ width: "100%" }} />
        <p id="rules" className="sub" style={{ fontSize: 14 }}>{t.rules}</p>
        <button type="submit" disabled={busy || !current || pw.length < 12 || !again}>{busy ? t.saving : t.save}</button>
      </form>
    </>
  );
}

export default function PasswordPage() {
  return <Suspense><PasswordForm /></Suspense>;
}
