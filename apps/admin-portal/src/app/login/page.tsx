"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiError, errorText, type OtpChallenge } from "@transpo/client";
import { LangPill, useLang } from "../i18n";
import { DEMO_MODE } from "../../demo/mode";
import { adminClient } from "../api";

type Lang = "fr" | "en";

const T = {
  fr: {
    bandTitle: "Portail des opérations", bandSub: "Courses, chauffeurs, paiements et rapports pour Pro Taxi et TransPo.",
    bandFoot: "Gatineau · Ottawa", demo: "Mode démo : entrez n’importe quel courriel, puis le code 123456.",
    title: "Connexion", sub: "Portail réservé au personnel TransPo. Un code à 6 chiffres vous sera envoyé par courriel.",
    email: "Courriel professionnel", send: "Recevoir un code", sending: "Envoi…", sentTo: "Code envoyé à", code: "Code à 6 chiffres",
    expires: "Le code expire dans 10 minutes.", signIn: "Se connecter", checking: "Vérification…", resend: "Renvoyer le code",
    resendIn: (s: number) => `Renvoyer dans ${s} s`, change: "Changer de courriel", resent: "Nouveau code envoyé. Utilisez le plus récent.",
    dev: "Développement : code", noCode: "Pas reçu de code ? Le courriel peut prendre une minute. Regardez aussi vos courriels indésirables.",
    lost: "Vous n’avez plus accès à ce courriel ? Demandez à un administrateur de mettre à jour votre accès.",
    errors: {
      invalid_email: "Adresse courriel invalide.", wrong_code: "Code incorrect.", code_expired: "Code expiré. Demandez-en un nouveau.",
      not_staff: "Ce compte n’a pas accès au portail. Demandez à un administrateur de vous ajouter.", account_disabled: "Ce compte est désactivé.",
      code_not_sent: "Le courriel n’a pas pu être envoyé. Réessayez.", network: "Impossible de joindre le serveur. Vérifiez votre connexion.",
    } as Record<string, string>,
    left: (n: number) => (n === 1 ? "Code incorrect. Il vous reste 1 essai." : `Code incorrect. Il vous reste ${n} essais.`),
    noMore: "Trop d’essais incorrects. Demandez un nouveau code.",
    wait: (s: number) => `Attendez ${s} s avant de demander un autre code.`, tooMany: (m: number) => `Trop de codes demandés. Réessayez dans ${m} min.`,
  },
  en: {
    bandTitle: "Operations portal", bandSub: "Trips, drivers, payments and reports for Pro Taxi and TransPo.",
    bandFoot: "Gatineau · Ottawa", demo: "Demo mode: enter any email, then the code 123456.",
    title: "Sign in", sub: "TransPo staff only. We’ll email you a 6-digit code.",
    email: "Work email", send: "Get a code", sending: "Sending…", sentTo: "Code sent to", code: "6-digit code",
    expires: "The code expires in 10 minutes.", signIn: "Sign in", checking: "Checking…", resend: "Resend code",
    resendIn: (s: number) => `Resend in ${s}s`, change: "Change email", resent: "New code sent. Use the latest one.",
    dev: "Development: code", noCode: "Didn’t get a code? The email can take a minute. Also look in your junk folder.",
    lost: "Lost access to this email? Ask an admin to update your access.",
    errors: {
      invalid_email: "Invalid email address.", wrong_code: "Wrong code.", code_expired: "Code expired. Ask for a new one.",
      not_staff: "This account has no portal access. Ask an admin to add you.", account_disabled: "This account is disabled.",
      code_not_sent: "The email could not be sent. Try again.", network: "Cannot reach the server. Check your connection.",
    } as Record<string, string>,
    left: (n: number) => (n === 1 ? "Wrong code. 1 try left." : `Wrong code. ${n} tries left.`),
    noMore: "Too many wrong tries. Ask for a new code.",
    wait: (s: number) => `Wait ${s}s before asking for another code.`, tooMany: (m: number) => `Too many codes requested. Try again in ${m} min.`,
  },
};

function useCountdown(until?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const { lang } = useLang();
  const t = T[lang];
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<OtpChallenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [resent, setResent] = useState(false);
  const [until, setUntil] = useState<number>();
  const cooldown = useCountdown(until);

  function explain(e: unknown): { text: string; dead?: boolean } {
    if (!(e instanceof ApiError)) return { text: t.errors.network };
    const body = e.body ?? {};
    const retry = typeof body.retry_after === "number" ? body.retry_after : undefined;
    if (retry) setUntil(Date.now() + retry * 1000);
    if (e.code === "wrong_code" && typeof body.attempts_left === "number") return body.attempts_left === 0 ? { text: t.noMore, dead: true } : { text: t.left(body.attempts_left) };
    if (e.code === "resend_too_soon") return { text: t.wait(retry ?? 30) };
    if (e.code === "too_many_codes") return { text: t.tooMany(Math.ceil((retry ?? 900) / 60)) };
    return { text: t.errors[e.code] ?? (e.status >= 500 ? t.errors.network : errorText(e, lang)), dead: e.code === "code_expired" };
  }

  async function send(e?: React.FormEvent, again = false) {
    e?.preventDefault();
    setBusy(true); setError(undefined); setResent(false);
    try {
      const ch = await adminClient().auth.start({ email: email.trim() }, lang === "en" ? "en-CA" : "fr-CA");
      setChallenge(ch); setCode(""); setResent(again);
      setUntil(Date.now() + (ch.resend_after ?? 30) * 1000);
    } catch (err) { setError(explain(err).text); }
    finally { setBusy(false); }
  }

  async function verify(e?: React.FormEvent, value = code) {
    e?.preventDefault();
    if (!challenge || value.length !== 6) return;
    setBusy(true); setError(undefined);
    try {
      await adminClient().auth.verify(challenge, value, { email: email.trim() });
      router.replace(next?.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) {
      const info = explain(err);
      setError(info.text); setCode("");
      if (err instanceof ApiError && err.code === "not_staff") setChallenge(undefined);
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
        <div className="foot">{t.bandFoot}</div>
      </section>
      <section className="auth-sheet">
    <div className="card login">
      <h1>{t.title}</h1>
      <p className="sub">{t.sub}</p>
      {DEMO_MODE ? <div className="soft-note">{t.demo}</div> : null}
      {error ? <div className="banner danger" role="alert">{error}</div> : null}
      {!challenge ? (
        <form onSubmit={send}>
          <label htmlFor="email">{t.email}</label>
          <input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" disabled={busy || !email.trim() || cooldown > 0}>{busy ? t.sending : cooldown > 0 ? t.resendIn(cooldown) : t.send}</button>
          <p className="sub" style={{ marginTop: 18, marginBottom: 0, fontSize: 14 }}>{t.lost}</p>
        </form>
      ) : (
        <form onSubmit={verify}>
          <p>{t.sentTo} <strong>{email.trim()}</strong>.</p>
          {challenge.dev_code && !DEMO_MODE ? <div className="banner warn">{t.dev} {challenge.dev_code}</div> : null}
          {resent ? <div className="banner">{t.resent}</div> : null}
          <label htmlFor="code">{t.code}</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required aria-describedby="code-hint"
            value={code} onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 6); setCode(v); if (v.length === 6) verify(undefined, v); }} />
          <p id="code-hint" className="sub" style={{ marginTop: -6, fontSize: 14 }}>{t.expires}</p>
          <div className="row">
            <button type="submit" disabled={busy || code.length !== 6}>{busy ? t.checking : t.signIn}</button>
            <button type="button" className="secondary" disabled={busy || cooldown > 0} onClick={() => send(undefined, true)}>{cooldown > 0 ? t.resendIn(cooldown) : t.resend}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setChallenge(undefined); setError(undefined); setResent(false); }}>{t.change}</button>
          </div>
          <p className="sub" style={{ marginTop: 18, marginBottom: 0, fontSize: 14 }}>{t.noCode} {t.lost}</p>
        </form>
      )}
    </div>
      </section>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
