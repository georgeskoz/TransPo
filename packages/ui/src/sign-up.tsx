/**
 * Sign-up, after the first sign-in: name, email (confirmed with a code) and consent to the legal documents.
 * Also shown alone, with "Our terms have changed", when a document gets a new version.
 *
 * Everyone needs a name and a confirmed email (receipts, account recovery without the phone; drivers
 * also get their contract and tax statements there). Riders without one are sent back here.
 * Drivers give their legal name.
 * Each document is accepted with its own box (Quebec Law 25: consent is specific and separate), and is
 * recorded with its version (POST /v1/me/consents).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import {
  pendingLegalDocs, type Account, type Consent, type LegalDoc, type LegalRole, type OtpChallenge, type Strings, type TransPoClient,
} from '@transpo/client';
import { Button, Field, FieldLabel, colors, space } from './index';
import { AuthShell, Section, SheetTitle, SoftNote } from './auth-shell';
import { Checkbox, CodeInput, TextLink, describeAuthError, emailLooksValid, useCountdown } from './auth-parts';

/** What the signed-in person still has to do before using the app. */
export interface AccountSetup {
  /** undefined while loading. */
  pending: LegalDoc[] | undefined;
  needsProfile: boolean;
  /** True when the sign-up screen must show (missing profile or documents to accept). */
  needed: boolean;
  loading: boolean;
  reload: () => void;
}

/**
 * Loads the person's consents and says whether sign-up (or re-consent) is needed. A network failure
 * doesn't lock people out: the app opens and the check runs again next launch.
 */
export function useAccountSetup(api: TransPoClient, account: Account | null | undefined, role: LegalRole, market: string): AccountSetup {
  const [consents, setConsents] = useState<Consent[] | null>();
  const [n, setN] = useState(0);
  const id = account?.id;
  const [loadedFor, setLoadedFor] = useState<string>();
  useEffect(() => {
    if (!id) { setConsents(undefined); setLoadedFor(undefined); return; }
    let live = true;
    // A reload keeps the previous answer on screen until the new one arrives (no flash of a spinner).
    if (loadedFor !== id) setConsents(undefined);
    api.auth.consents().then((c) => { if (live) { setConsents(c); setLoadedFor(id); } })
      .catch(() => { if (live) { setConsents(null); setLoadedFor(id); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, id, n]);
  const pending = consents === undefined ? undefined : consents === null ? [] : pendingLegalDocs(role, market, consents);
  const needsProfile = !!account && (!account.full_name?.trim() || !account.email_verified);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return useMemo(() => ({
    pending, needsProfile,
    needed: !!account && (needsProfile || !!pending?.length),
    loading: !!account && consents === undefined,
    reload,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [consents, needsProfile, !!account, reload, role, market]);
}

export interface CompleteAccountProps {
  api: TransPoClient;
  s: Strings;
  locale: 'fr-CA' | 'en-CA';
  role: LegalRole;
  account: Account;
  setup: AccountSetup;
  /** Opens a document (the app's /legal/<id> screen). */
  onOpenDoc: (id: string) => void;
  /** Called with the updated account once everything is saved. */
  onDone: (a: Account) => void;
  onSignOut?: () => void;
  /** Brand block in the dark band at the top. */
  hero: React.ReactNode;
  insetTop?: number;
  language?: { value: 'fr' | 'en'; onChange: (v: 'fr' | 'en') => void };
}

export function CompleteAccount({ api, s, locale, role, account, setup, onOpenDoc, onDone, onSignOut, hero, insetTop, language }: CompleteAccountProps) {
  const a = s.auth;
  const driver = role === 'driver';
  const docs = setup.pending ?? [];
  const lang = locale === 'en-CA' ? 'en' : 'fr';
  const [name, setName] = useState(account.full_name ?? '');
  const [email, setEmail] = useState(account.email_verified ? account.email ?? '' : '');
  const [confirmed, setConfirmed] = useState(account.email_verified ? account.email ?? undefined : undefined);
  const [ch, setCh] = useState<OtpChallenge>();
  const [code, setCode] = useState('');
  const [codeBad, setCodeBad] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number>();
  const cooldown = useCountdown(cooldownUntil);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [nameError, setNameError] = useState<string>();
  const [emailError, setEmailError] = useState<string>();

  const profileStep = setup.needsProfile;
  const emailDone = !!confirmed && confirmed === email.trim().toLowerCase();

  const fail = (e: unknown) => {
    const info = describeAuthError(e, s);
    setError(info.text);
    if (info.retryAfter) setCooldownUntil(Date.now() + info.retryAfter * 1000);
    return info;
  };

  async function sendEmailCode() {
    setBusy(true); setError(undefined); setEmailError(undefined);
    try {
      const c = await api.auth.requestEmailCode(email.trim(), locale);
      setCh(c); setCode(''); setCodeBad(false);
      setCooldownUntil(Date.now() + (c.resend_after ?? 30) * 1000);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function confirmEmail(v = code) {
    if (!ch || v.length !== 6) return;
    setBusy(true); setError(undefined);
    try {
      const u = await api.auth.confirmEmail(ch, v, email.trim().toLowerCase());
      setConfirmed((u.email ?? email).toLowerCase()); setCh(undefined);
    } catch (e) {
      const info = fail(e);
      setCodeBad(true); setCode('');
      if (info.codeDead) setCh(undefined);
    } finally { setBusy(false); }
  }

  async function finish() {
    setError(undefined); setNameError(undefined); setEmailError(undefined);
    if (profileStep) {
      if (!name.trim()) { setNameError(a.nameNeeded); return; }
      if (!emailDone) { setEmailError(email.trim() && emailLooksValid(email) ? a.emailNotConfirmed : a.emailNeeded); return; }
    }
    if (docs.some((d) => !ticked[d.id])) { setError(a.acceptNeeded); return; }
    setBusy(true);
    try {
      let user = account;
      if (profileStep) user = (await api.auth.updateProfile({ full_name: name.trim(), locale })).user;
      if (docs.length) await api.auth.acceptConsents(docs.map((d) => ({ document: d.id, version: d.version })), locale);
      if (confirmed) user = { ...user, email: confirmed, email_verified: true };
      onDone(user);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  const reconsentOnly = !profileStep;
  const title = reconsentOnly ? a.consentUpdatedTitle : driver ? a.driverSignupTitle : a.signupTitle;
  const sub = reconsentOnly ? a.consentUpdatedSub : driver ? a.driverSignupSub : a.signupSub;

  return (
    <AuthShell hero={hero} insetTop={insetTop} language={language}>
      <SheetTitle title={title} sub={sub} />

      {profileStep ? (
        <Section>
          <Field
            label={driver ? a.legalName : a.fullName} placeholder={a.namePlaceholder} value={name} onChangeText={(v) => { setName(v); setNameError(undefined); }}
            autoComplete="name" textContentType="name" autoCapitalize="words" error={nameError} maxLength={120}
          />
          {emailDone ? (
            <View>
              <FieldLabel>{a.emailRequired}</FieldLabel>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#ECFDF5', borderRadius: 14, paddingHorizontal: 14, minHeight: 54 }}>
                <Text style={{ fontSize: 18, color: colors.parcel, fontWeight: '900' }}>✓</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, color: colors.ink, fontWeight: '600' }} numberOfLines={1}>{confirmed}</Text>
                  <Text style={{ fontSize: 13, color: '#047857' }}>{a.emailConfirmed}</Text>
                </View>
                <TextLink title={a.change} onPress={() => { setConfirmed(undefined); setEmail(''); }} />
              </View>
            </View>
          ) : (
            <View style={{ gap: space(2) }}>
              <Field
                label={a.emailRequired} placeholder={a.emailPlaceholder} value={email}
                onChangeText={(v) => { setEmail(v); setEmailError(undefined); if (ch) setCh(undefined); }}
                keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress"
                hint={driver ? a.emailWhyDriver : a.emailWhy}
                error={emailError ?? (email.trim() && !emailLooksValid(email) && email.includes('@') && email.includes('.') ? a.emailInvalid : undefined)}
              />
              {!ch ? (
                <Button title={cooldown > 0 ? a.resendIn(cooldown) : a.sendEmailCode} variant="secondary" onPress={sendEmailCode}
                  loading={busy} disabled={!emailLooksValid(email) || cooldown > 0} />
              ) : (
                <View style={{ gap: space(3), backgroundColor: colors.bg, borderRadius: 16, padding: space(4) }}>
                  <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 21 }}>{a.emailCodeSent(email.trim())}</Text>
                  <CodeInput value={code} onChange={(v) => { setCode(v); setCodeBad(false); }} onComplete={(v) => confirmEmail(v)} label={a.codeLabel} error={codeBad} />
                  <Button title={a.confirm} onPress={() => confirmEmail()} loading={busy} disabled={code.length !== 6} />
                  <TextLink title={cooldown > 0 ? a.resendIn(cooldown) : a.resend} onPress={sendEmailCode} disabled={busy || cooldown > 0} />
                </View>
              )}
            </View>
          )}
        </Section>
      ) : null}

      {docs.length ? (
        <Section title={a.consentTitle}>
          <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: -space(1) }}>{a.consentIntro}</Text>
          <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 16, paddingHorizontal: space(3), paddingVertical: space(1) }}>
            {docs.map((d, i) => (
              <View key={d.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: colors.line, paddingVertical: space(2) }}>
                <Checkbox
                  checked={!!ticked[d.id]} onChange={(v) => { setTicked((t) => ({ ...t, [d.id]: v })); setError(undefined); }}
                  label={a.accept(d.title[lang])} linkTitle={a.read} onLink={() => onOpenDoc(d.id)}
                />
              </View>
            ))}
          </View>
          <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>{a.consentWithdraw}</Text>
        </Section>
      ) : null}

      {/* Next to the button, so it is seen on small phones where the top of the form is scrolled away. */}
      {error ? <SoftNote tone="danger" text={error} /> : null}
      <View style={{ gap: space(1) }}>
        <Button title={reconsentOnly ? a.acceptContinue : a.createAccount} onPress={finish} loading={busy && !ch} />
        {onSignOut ? <TextLink title={s.signOut} onPress={onSignOut} /> : null}
      </View>
    </AuthShell>
  );
}
