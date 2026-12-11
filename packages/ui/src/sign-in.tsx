/**
 * Sign-in and sign-up by phone, shared by the rider and driver apps. Passwordless: a 6-digit code by SMS.
 * The first screen has two tabs, "Sign in" (returning people, the default) and "Create account". Both send
 * a code to the number; "Sign in" never creates an account: with an unknown number it offers to create one
 * with the same code, or to recover an account that had another number.
 * There is no password to forget; "forgot" means losing the phone number, so recovery is by the email the
 * person confirmed on their account: a code by email signs them in, then they confirm their new number
 * (which signs out every other device). Without a confirmed email, support verifies them by hand.
 *
 *   Sign in | Create account: phone -> code -> signed in (new accounts then see CompleteAccount)
 *   Sign in with an unknown number -> "No account" -> create with this number | other number | recover
 *   "Can't sign in? Recover my account by email" -> email -> code -> new number -> code -> signed in
 */
import React, { useState } from 'react';
import { Linking, Text, TextInput, View } from 'react-native';
import { ApiError, DEMO_CODE, type OtpChallenge, type SignInIntent, type SignInResult, type Strings, type TransPoClient } from '@transpo/client';
import { Button, FieldLabel, Field, Segmented, colors, space } from './index';
import { AuthShell, SheetTitle, SoftNote } from './auth-shell';
import { CodeInput, TextLink, describeAuthError, displayPhone, emailLooksValid, formatPhone, phoneComplete, useCountdown } from './auth-parts';

export interface SignInProps {
  api: TransPoClient;
  s: Strings;
  /** Line under the title of each tab ("Sign in", "Create account"). */
  subtitles: Record<SignInIntent, string>;
  locale: 'fr-CA' | 'en-CA';
  /** Called once signed in (after a recovered account has confirmed its new number, or chosen "Later"). */
  onSignedIn: (r?: SignInResult) => void;
  /** Brand block in the dark band at the top (logo, name, "Powered by TransPo"). */
  hero: React.ReactNode;
  /** Top safe-area inset, so the band clears the status bar. */
  insetTop?: number;
  /** FR | EN switch in the band's corner. */
  language?: { value: 'fr' | 'en'; onChange: (v: 'fr' | 'en') => void };
  /** Shown when someone can't recover by email (EXPO_PUBLIC_SUPPORT_EMAIL). */
  supportEmail?: string;
}

type Step =
  | { k: 'phone' }
  | { k: 'code'; ch: OtpChallenge }
  | { k: 'noAccount'; ch: OtpChallenge; code: string }
  | { k: 'recover' }
  | { k: 'recoverCode'; ch: OtpChallenge }
  | { k: 'newPhone'; r: SignInResult }
  | { k: 'newPhoneCode'; r: SignInResult; ch: OtpChallenge };

export function SignInScreen({ api, s, subtitles, locale, onSignedIn, hero, insetTop, language, supportEmail }: SignInProps) {
  const a = s.auth;
  const [step, setStep] = useState<Step>({ k: 'phone' });
  const [mode, setMode] = useState<SignInIntent>('sign_in');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** When the next code may be sent to each phone or email (the server limits each destination). */
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({});
  const dest = step.k === 'recover' || step.k === 'recoverCode' ? `e:${email.trim().toLowerCase()}`
    : step.k === 'newPhone' || step.k === 'newPhoneCode' ? `p:${newPhone.replace(/\D/g, '')}` : `p:${phone.replace(/\D/g, '')}`;
  const cooldown = useCountdown(cooldowns[dest]);
  const wait = (sec: number) => setCooldowns((c) => ({ ...c, [dest]: Date.now() + sec * 1000 }));

  const fail = (e: unknown) => {
    const info = describeAuthError(e, s);
    setError(info.text);
    if (info.retryAfter) wait(info.retryAfter);
  };
  const started = (ch: OtpChallenge) => { wait(ch.resend_after ?? 30); return ch; };

  async function run(f: () => Promise<void>) {
    setBusy(true); setError(undefined);
    try { await f(); } catch (e) { fail(e); } finally { setBusy(false); }
  }

  const sendPhone = () => run(async () => { setStep({ k: 'code', ch: started(await api.auth.start({ phone }, locale)) }); });
  const sendRecover = () => run(async () => { setStep({ k: 'recoverCode', ch: started(await api.auth.start({ email: email.trim() }, locale, 'recover')) }); });
  const sendNewPhone = (r: SignInResult) => run(async () => { setStep({ k: 'newPhoneCode', r, ch: started(await api.auth.requestPhoneCode(newPhone, locale)) }); });

  const back = (to: Step) => { setError(undefined); setStep(to); };
  const support = supportEmail ? () => Linking.openURL(`mailto:${supportEmail}`).catch(() => undefined) : undefined;

  let body: React.ReactNode;
  /** Above the title: the "Sign in | Create account" tabs on the first screen. */
  let tabs: React.ReactNode = null;
  let title = mode === 'sign_in' ? a.signInTitle : a.signUpTitle;
  let sub: string | undefined = subtitles[mode];
  const recoverLink = <TextLink title={a.forgotLink} onPress={() => back({ k: 'recover' })} />;
  const signedIn = async (r: SignInResult) => {
    // A new account keeps the language chosen on this screen (accounts start in French).
    if (r.newAccount && r.user.locale !== locale) await api.auth.updateProfile({ locale }).catch(() => undefined);
    onSignedIn(r);
  };

  switch (step.k) {
    case 'phone':
      tabs = (
        <Segmented
          options={[{ value: 'sign_in', label: a.tabSignIn }, { value: 'sign_up', label: a.tabSignUp }]}
          value={mode} onChange={(m) => { setError(undefined); setMode(m); }}
        />
      );
      body = (
        <>
          <View style={{ gap: space(3) }}>
            <PhoneField label={s.phone} value={phone} onChange={setPhone} onSubmit={() => phoneComplete(phone) && sendPhone()} autoFocus={false} />
            <Button title={a.continue} onPress={sendPhone} loading={busy} disabled={!phoneComplete(phone) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : <Text style={hint}>{a.smsRates}</Text>}
          </View>
          <Divider />
          <View style={{ gap: space(1) }}>
            <Text style={hint}>{mode === 'sign_in' ? a.forgotTitle : a.haveAccountOtherNumber}</Text>
            {recoverLink}
          </View>
        </>
      );
      break;

    case 'code':
      title = a.codeTitle; sub = a.codeSentSms(displayPhone(phone));
      body = (
        <CodeStep
          key={step.ch.challenge_id} s={s} ch={step.ch} cooldown={cooldown} onError={fail} clearError={() => setError(undefined)}
          verify={async (code) => {
            let r: SignInResult;
            try {
              r = await api.auth.verify(step.ch, code, { phone }, 'sign_in', mode);
            } catch (e) {
              // "Sign in" with a number no account uses: the code still works for "Create my account".
              if (e instanceof ApiError && e.code === 'no_account') { setStep({ k: 'noAccount', ch: step.ch, code }); return; }
              throw e;
            }
            await signedIn(r);
          }}
          resend={async () => setStep({ k: 'code', ch: started(await api.auth.start({ phone }, locale)) })}
          changeLabel={a.notMyNumber} onChange={() => back({ k: 'phone' })}
          tips={a.noCodeTips} extra={recoverLink}
        />
      );
      break;

    case 'noAccount':
      title = a.noAccountTitle; sub = a.noAccountSub(displayPhone(phone));
      body = (
        <>
          <View style={{ gap: space(3) }}>
            <Button
              title={a.createWithNumber} loading={busy}
              onPress={() => run(async () => {
                const { ch, code } = step;
                try {
                  await signedIn(await api.auth.verify(ch, code, { phone }, 'sign_in', 'sign_up'));
                } catch (e) {
                  // The code was used up meanwhile (expired, too many tries): send a fresh one for sign-up.
                  if (e instanceof ApiError && (e.code === 'code_expired' || e.code === 'wrong_code')) {
                    setMode('sign_up'); setStep({ k: 'code', ch: started(await api.auth.start({ phone }, locale)) });
                    return;
                  }
                  throw e;
                }
              })}
            />
            <Button title={a.otherNumber} variant="secondary" onPress={() => { setPhone(''); back({ k: 'phone' }); }} />
          </View>
          <Divider />
          <View style={{ gap: space(1) }}>
            <Text style={hint}>{a.haveAccountOtherNumber}</Text>
            {recoverLink}
          </View>
        </>
      );
      break;

    case 'recover':
      title = a.recoverTitle; sub = a.recoverSub;
      body = (
        <>
          <View style={{ gap: space(1) }}>
            <Field
              label={a.email} placeholder={a.emailPlaceholder} value={email} onChangeText={setEmail}
              keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress"
              onSubmitEditing={() => emailLooksValid(email) && sendRecover()}
            />
            <Button title={a.sendCode} onPress={sendRecover} loading={busy} disabled={!emailLooksValid(email) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : null}
          </View>
          <View style={helpBox}>
            <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 21 }}>{a.noEmailHelp}</Text>
            {support ? <Button title={a.contactSupport} variant="secondary" onPress={support} /> : null}
          </View>
          <TextLink title={a.backToSignIn} onPress={() => back({ k: 'phone' })} />
        </>
      );
      break;

    case 'recoverCode':
      title = a.codeTitle; sub = a.codeSentEmail(email.trim());
      body = (
        <CodeStep
          key={step.ch.challenge_id} s={s} ch={step.ch} cooldown={cooldown} onError={fail} clearError={() => setError(undefined)}
          verify={async (code) => {
            const r = await api.auth.verify(step.ch, code, { email: email.trim() }, 'recover');
            setNewPhone(''); setStep({ k: 'newPhone', r });
          }}
          resend={async () => setStep({ k: 'recoverCode', ch: started(await api.auth.start({ email: email.trim() }, locale, 'recover')) })}
          changeLabel={a.notMyEmail} onChange={() => back({ k: 'recover' })} tips={a.noCodeTipsEmail}
        />
      );
      break;

    case 'newPhone':
      title = a.newPhoneTitle; sub = a.newPhoneSub;
      body = (
        <>
          <View style={{ gap: space(3) }}>
            <PhoneField label={s.phone} value={newPhone} onChange={setNewPhone} onSubmit={() => phoneComplete(newPhone) && sendNewPhone(step.r)} />
            <Button title={a.continue} onPress={() => sendNewPhone(step.r)} loading={busy} disabled={!phoneComplete(newPhone) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : <Text style={hint}>{a.smsRates}</Text>}
          </View>
          <TextLink title={a.later} onPress={() => onSignedIn(step.r)} />
        </>
      );
      break;

    case 'newPhoneCode':
      title = a.codeTitle; sub = a.codeSentSms(displayPhone(newPhone));
      body = (
        <CodeStep
          key={step.ch.challenge_id} s={s} ch={step.ch} cooldown={cooldown} onError={fail} clearError={() => setError(undefined)}
          verify={async (code) => { await api.auth.confirmPhone(step.ch, code, newPhone); onSignedIn(step.r); }}
          resend={async () => setStep({ k: 'newPhoneCode', r: step.r, ch: started(await api.auth.requestPhoneCode(newPhone, locale)) })}
          changeLabel={a.notMyNumber} onChange={() => back({ k: 'newPhone', r: step.r })} tips={a.noCodeTips}
        />
      );
      break;
  }

  return (
    <AuthShell hero={hero} insetTop={insetTop} language={language}>
      {tabs}
      <SheetTitle title={title} sub={sub} />
      {api.demo ? <SoftNote text={`🔑  ${s.demoCodeHint} ${DEMO_CODE}`} /> : null}
      {error ? <SoftNote tone="danger" text={error} /> : null}
      {body}
    </AuthShell>
  );
}

const hint = { color: colors.muted, fontSize: 13, textAlign: 'center' as const, lineHeight: 18 };
const helpBox = { backgroundColor: colors.bg, borderRadius: 14, padding: space(4), gap: space(3) };

function Divider() {
  return <View style={{ height: 1, backgroundColor: colors.line, marginVertical: -space(1) }} />;
}

/** Mobile number with a fixed +1 in front, formatted as it is typed. */
export function PhoneField({ label, value, onChange, onSubmit, autoFocus = true }: {
  label: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; autoFocus?: boolean;
}) {
  const intl = value.trim().startsWith('+');
  const [focused, setFocused] = useState(false);
  return (
    <View>
      <FieldLabel>{label}</FieldLabel>
      <View style={{
        flexDirection: 'row', alignItems: 'center', minHeight: 58, borderRadius: 16, borderWidth: 2,
        borderColor: focused ? colors.brand : colors.line, backgroundColor: focused ? colors.card : colors.bg, overflow: 'hidden',
      }}>
        {!intl ? (
          <View style={{ paddingHorizontal: 14, alignSelf: 'stretch', justifyContent: 'center', borderRightWidth: 1, borderRightColor: colors.line }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>🇨🇦  +1</Text>
          </View>
        ) : null}
        <TextInput
          value={value} onChangeText={(v) => onChange(formatPhone(v))} placeholder="819 555-0101" placeholderTextColor="#94A3B8"
          keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" autoFocus={autoFocus}
          onSubmitEditing={onSubmit} returnKeyType="next" accessibilityLabel={label}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          style={{ flex: 1, minWidth: 0, paddingHorizontal: 14, minHeight: 56, fontSize: 20, fontWeight: '600', color: colors.ink, letterSpacing: 0.8 }}
        />
      </View>
    </View>
  );
}

/** Enter a 6-digit code: submits by itself at the 6th digit, shows tries left, resend with countdown. */
export function CodeStep({ s, ch, cooldown, verify, resend, onError, clearError, changeLabel, onChange, tips, extra }: {
  s: Strings; ch: OtpChallenge; cooldown: number;
  verify: (code: string) => Promise<void>; resend: () => Promise<void>;
  onError: (e: unknown) => void; clearError: () => void;
  changeLabel: string; onChange: () => void; tips: string; extra?: React.ReactNode;
}) {
  const a = s.auth;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [dead, setDead] = useState(false);
  const [bad, setBad] = useState(false);
  const [resent, setResent] = useState(false);
  const [help, setHelp] = useState(false);

  async function submit(c = code) {
    if (c.length !== 6 || busy) return;
    setBusy(true); clearError(); setBad(false);
    try { await verify(c); } catch (e) {
      const info = describeAuthError(e, s);
      if (info.codeDead) setDead(true);
      setBad(true); setCode(''); onError(e);
    } finally { setBusy(false); }
  }
  async function again() {
    setBusy(true); clearError();
    try { await resend(); setResent(true); } catch (e) { onError(e); } finally { setBusy(false); }
  }

  return (
    <>
      <View style={{ gap: space(3) }}>
        <CodeInput value={code} onChange={(v) => { setCode(v); if (bad) setBad(false); }} onComplete={(v) => submit(v)} label={a.codeLabel} error={bad} editable={!dead} />
        {resent ? <Text style={[hint, { color: colors.parcel, fontWeight: '600' }]}>{a.resent}</Text> : <Text style={hint}>{a.expires(Math.round(ch.expires_in / 60))}</Text>}
        <Button title={s.verify} onPress={() => submit()} loading={busy} disabled={code.length !== 6 || dead} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: space(2) }}>
          <TextLink title={changeLabel} onPress={onChange} />
          <TextLink title={cooldown > 0 ? a.resendIn(cooldown) : a.resend} onPress={again} disabled={busy || cooldown > 0} />
        </View>
      </View>
      <View>
        <TextLink title={a.noCodeTitle} onPress={() => setHelp((h) => !h)} />
        {help ? <View style={helpBox}><Text style={{ color: colors.ink, fontSize: 15, lineHeight: 21 }}>{tips}</Text>{extra}</View> : null}
      </View>
    </>
  );
}
