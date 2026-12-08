"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiError, type OtpChallenge } from "@transpo/client";
import { adminClient } from "../api";

const errors: Record<string, string> = {
  invalid_email: "Adresse courriel invalide.",
  wrong_code: "Code incorrect.",
  code_expired: "Code expiré. Demandez-en un nouveau.",
  too_many_codes: "Trop de codes demandés. Réessayez dans 15 minutes.",
  not_staff: "Ce compte n’a pas accès au portail. Demandez à un administrateur de vous ajouter.",
  account_disabled: "Ce compte est désactivé.",
  code_not_sent: "Le courriel n’a pas pu être envoyé.",
};
const explain = (e: unknown) => (e instanceof ApiError ? errors[e.code] ?? e.message : "Impossible de joindre l’API.");

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<OtpChallenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true); setError(undefined);
    try { setChallenge(await adminClient().auth.start({ email }, "fr-CA")); setCode(""); }
    catch (err) { setError(explain(err)); }
    finally { setBusy(false); }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setBusy(true); setError(undefined);
    try {
      await adminClient().auth.verify(challenge, code, { email });
      router.replace(next?.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) {
      setError(explain(err));
      if (err instanceof ApiError && (err.code === "code_expired" || err.code === "not_staff")) setChallenge(undefined);
    } finally { setBusy(false); }
  }

  return (
    <div className="card login">
      <h1>Connexion</h1>
      <p className="sub">Portail réservé au personnel TransPo. Un code à 6 chiffres vous sera envoyé par courriel.</p>
      {error ? <div className="banner danger">{error}</div> : null}
      {!challenge ? (
        <form onSubmit={send}>
          <label htmlFor="email">Courriel</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" disabled={busy || !email}>Recevoir un code</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <p>Code envoyé à <strong>{email}</strong>.</p>
          {challenge.dev_code ? <div className="banner warn">Développement : code {challenge.dev_code}</div> : null}
          <label htmlFor="code">Code</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
          <div className="row">
            <button type="submit" disabled={busy || code.length !== 6}>Se connecter</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => send()}>Renvoyer</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setChallenge(undefined); setError(undefined); }}>Changer de courriel</button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
