"use client";
/**
 * Public account deletion page, for people who no longer have the app (Google Play requires a web link,
 * listed in the Play Console Data safety form). Same flow as in the apps: sign in with a code, see what
 * is erased and kept, confirm with a second code. Linked as https://<admin domain>/delete-account.
 */
import { useMemo, useState } from "react";
import {
  ApiError, createClient, errorText, memoryStore, money, t,
  type DeletionBlocker, type DeletionStatus, type Locale, type OtpChallenge,
} from "@transpo/client";
import { useLang } from "../i18n";

const web = {
  fr: {
    lead: "Supprimez votre compte TransPo (passager ou chauffeur) sans l’application. Vous recevrez un code par texto pour prouver que le numéro est à vous.",
    which: "Type de compte", rider: "Passager", driver: "Chauffeur", phone: "Numéro de cellulaire du compte",
    sendCode: "Recevoir un code", signInCode: "Code reçu par texto", next: "Continuer", start: "Recommencer",
    other: (email: string) => `Vous préférez nous écrire ? Courriel : ${email}. Nous traitons la demande dans les 30 jours.`,
    invalid_phone: "Numéro invalide. Exemple : 819 555-0101",
  },
  en: {
    lead: "Delete your TransPo account (rider or driver) without the app. We’ll text you a code to prove the number is yours.",
    which: "Account type", rider: "Rider", driver: "Driver", phone: "The account’s mobile number",
    sendCode: "Get a code", signInCode: "Code sent by text", next: "Continue", start: "Start over",
    other: (email: string) => `Prefer to write to us? Email: ${email}. We handle requests within 30 days.`,
    invalid_phone: "Invalid number. Example: 613 555-0101",
  },
};

/** Support address for deletion requests by email (NEXT_PUBLIC_SUPPORT_EMAIL). Defaults to TransPo's support address. */
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "transpoeze@gmail.com";

type Step = "phone" | "signin" | "review" | "confirm" | "done";

export default function DeleteAccountPage() {
  const { lang: locale, setLang: setLocale } = useLang();
  const [role, setRole] = useState<"rider" | "driver">("rider");
  const api = useMemo(() => createClient({ baseUrl: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000", role, store: memoryStore() }), [role]);
  const s = t(locale), d = s.del, w = web[locale];
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<OtpChallenge & { destination?: string }>();
  const [status, setStatus] = useState<DeletionStatus>();
  const [blockers, setBlockers] = useState<DeletionBlocker[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const explain = (e: unknown) => {
    const key = e instanceof ApiError ? e.code : "network";
    return key === "invalid_phone" ? w.invalid_phone : (d.errors as Record<string, string>)[key] ?? (s.authErrors as Record<string, string>)[key] ?? errorText(e, locale);
  };
  const blockerText = (b: DeletionBlocker) => (b.code === "unpaid_payouts" ? d.blockers.unpaid_payouts(money(b.amount_cents, locale)) : d.blockers[b.code]);
  const lc = locale === "en" ? "en-CA" : "fr-CA";

  async function run(f: () => Promise<void>) {
    setBusy(true); setError(undefined);
    try { await f(); } catch (e) {
      if (e instanceof ApiError && e.code === "cannot_delete_yet") setBlockers((e.body?.blockers as DeletionBlocker[]) ?? []);
      else setError(explain(e));
    } finally { setBusy(false); }
  }

  const sendSignIn = (e?: React.FormEvent) => { e?.preventDefault(); return run(async () => { setChallenge(await api.auth.start({ phone }, lc)); setCode(""); setStep("signin"); }); };
  const signIn = (e: React.FormEvent) => { e.preventDefault(); return run(async () => {
    await api.auth.verify(challenge!, code, { phone });
    const st = await api.auth.deletionStatus();
    setStatus(st); setBlockers(st.blockers); setStep("review");
  }); };
  const sendConfirm = () => run(async () => { setChallenge(await api.auth.requestDeletionCode(lc)); setCode(""); setStep("confirm"); });
  const confirm = (e: React.FormEvent) => { e.preventDefault(); return run(async () => { await api.auth.deleteAccount(challenge!, code, "web"); setStep("done"); }); };
  const reset = () => { api.auth.signOut(); setStep("phone"); setChallenge(undefined); setCode(""); setStatus(undefined); setBlockers([]); setError(undefined); };

  const codeInput = (
    <input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus required
      value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
  );

  return (
    <div className="card login">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ margin: 0 }}>{d.title}</h1>
        <button type="button" className="secondary" onClick={() => setLocale(locale === "fr" ? "en" : "fr")}>{locale === "fr" ? "English" : "Français"}</button>
      </div>
      <p className="sub" style={{ marginTop: 12 }}>{w.lead}</p>
      {error ? <div className="banner danger">{error}</div> : null}

      {step === "phone" ? (
        <form onSubmit={sendSignIn}>
          <label>{w.which}</label>
          <div className="row" style={{ marginBottom: 14 }}>
            {(["rider", "driver"] as const).map((r) => (
              <button key={r} type="button" className={role === r ? "" : "secondary"} onClick={() => setRole(r)} aria-pressed={role === r}>{w[r]}</button>
            ))}
          </div>
          <label htmlFor="phone">{w.phone}</label>
          <input id="phone" type="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="819 555-0101" />
          <button type="submit" disabled={busy || !phone}>{w.sendCode}</button>
        </form>
      ) : null}

      {step === "signin" ? (
        <form onSubmit={signIn}>
          <p>{s.codeSentTo} <strong>{phone}</strong>.</p>
          {challenge?.dev_code ? <div className="banner warn">Dev: {challenge.dev_code}</div> : null}
          <label htmlFor="code">{w.signInCode}</label>
          {codeInput}
          <div className="row">
            <button type="submit" disabled={busy || code.length !== 6}>{w.next}</button>
            <button type="button" className="secondary" disabled={busy} onClick={reset}>{w.start}</button>
          </div>
        </form>
      ) : null}

      {step === "review" || step === "confirm" ? (
        <>
          <p>{d.intro}</p>
          {role === "driver" ? <p>{d.introDriver}</p> : null}
          <p className="sub">{d.kept(status?.retention_years ?? 6)}</p>
          {blockers.length ? (
            <div className="banner warn">{d.blocked}<ul>{blockers.map((b) => <li key={b.code}>{blockerText(b)}</li>)}</ul></div>
          ) : null}
        </>
      ) : null}

      {step === "review" ? (
        <div className="row">
          <button type="button" className="danger" disabled={busy || blockers.length > 0} onClick={sendConfirm}>{d.sendCode}</button>
          <button type="button" className="secondary" disabled={busy} onClick={reset}>{d.cancel}</button>
        </div>
      ) : null}

      {step === "confirm" ? (
        <form onSubmit={confirm}>
          <p>{d.codeSentTo} <strong>{challenge?.destination}</strong>.</p>
          {challenge?.dev_code ? <div className="banner warn">Dev: {challenge.dev_code}</div> : null}
          <label htmlFor="code">{d.code}</label>
          {codeInput}
          <div className="row">
            <button type="submit" className="danger" disabled={busy || code.length !== 6 || blockers.length > 0}>{d.confirm}</button>
            <button type="button" className="secondary" disabled={busy} onClick={reset}>{d.cancel}</button>
          </div>
        </form>
      ) : null}

      {step === "done" ? <div className="banner">{d.done}</div> : null}
      {SUPPORT_EMAIL ? <p className="sub" style={{ marginTop: 18, marginBottom: 0, fontSize: 14 }}>{w.other(SUPPORT_EMAIL)}</p> : null}
    </div>
  );
}
