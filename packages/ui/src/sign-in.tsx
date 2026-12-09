/**
 * Sign-in and sign-up by phone, shared by the rider and driver apps. Passwordless: a 6-digit code by SMS.
 * There is no password to forget; "forgot" means losing the phone number, so recovery is by the email the
 * person confirmed on their account: a code by email signs them in, then they confirm their new number
 * (which signs out every other device). Without a confirmed email, support verifies them by hand.
 *
 *   phone -> code -> signed in (new accounts then see CompleteAccount)
 *   "I can't use this number" -> email -> code -> new number -> code -> signed in
 */
import React, { useState } from 'react';
import { Linking, Text, TextInput, View } from 'react-native';
import { DEMO_CODE, type OtpChallenge, type SignInResult, type Strings, type TransPoClient } from '@transpo/client';
import { Banner, Button, Card, FieldLabel, Field, Screen, Title, colors, space } from './index';
import { CodeInput, TextLink, describeAuthError, displayPhone, emailLooksValid, formatPhone, phoneComplete, useCountdown } from './auth-parts';

export interface SignInProps {
  api: TransPoClient;
  s: Strings;
  subtitle: string;
  locale: 'fr-CA' | 'en-CA';
  /** Called once signed in (after a recovered account has confirmed its new number, or chosen "Later"). */
  onSignedIn: (r?: SignInResult) => void;
  /** Language switch, shown above the form. */
  header?: React.ReactNode;
  /** Shown when someone can't recover by email (EXPO_PUBLIC_SUPPORT_EMAIL). */
  supportEmail?: string;
}

type Step =
  | { k: 'phone' }
  | { k: 'code'; ch: OtpChallenge }
  | { k: 'recover' }
  | { k: 'recoverCode'; ch: OtpChallenge }
  | { k: 'newPhone'; r: SignInResult }
  | { k: 'newPhoneCode'; r: SignInResult; ch: OtpChallenge };

export function SignInScreen({ api, s, subtitle, locale, onSignedIn, header, supportEmail }: SignInProps) {
  const a = s.auth;
  const [step, setStep] = useState<Step>({ k: 'phone' });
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
  let title = a.phoneTitle;
  let sub: string | undefined = subtitle;

  switch (step.k) {
    case 'phone':
      body = (
        <>
          <Card>
            <PhoneField label={s.phone} value={phone} onChange={setPhone} onSubmit={() => phoneComplete(phone) && sendPhone()} autoFocus={false} />
            <Button title={a.continue} onPress={sendPhone} loading={busy} disabled={!phoneComplete(phone) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : <Text style={hint}>{a.smsRates}</Text>}
          </Card>
          <TextLink title={a.lostPhone} onPress={() => back({ k: 'recover' })} />
        </>
      );
      break;

    case 'code':
      title = a.codeTitle; sub = a.codeSentSms(displayPhone(phone));
      body = (
        <CodeStep
          key={step.ch.challenge_id} s={s} ch={step.ch} cooldown={cooldown} onError={fail} clearError={() => setError(undefined)}
          verify={async (code) => {
            const r = await api.auth.verify(step.ch, code, { phone });
            // A new account keeps the language chosen on this screen (accounts start in French).
            if (r.newAccount && r.user.locale !== locale) await api.auth.updateProfile({ locale }).catch(() => undefined);
            onSignedIn(r);
          }}
          resend={async () => setStep({ k: 'code', ch: started(await api.auth.start({ phone }, locale)) })}
          changeLabel={a.notMyNumber} onChange={() => back({ k: 'phone' })}
          tips={a.noCodeTips} extra={<TextLink title={a.lostPhone} onPress={() => back({ k: 'recover' })} />}
        />
      );
      break;

    case 'recover':
      title = a.recoverTitle; sub = a.recoverSub;
      body = (
        <>
          <Card>
            <Field
              label={a.email} placeholder={a.emailPlaceholder} value={email} onChangeText={setEmail}
              keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress"
              onSubmitEditing={() => emailLooksValid(email) && sendRecover()}
            />
            <Button title={a.sendCode} onPress={sendRecover} loading={busy} disabled={!emailLooksValid(email) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : null}
          </Card>
          <Card>
            <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 21 }}>{a.noEmailHelp}</Text>
            {support ? <Button title={a.contactSupport} variant="secondary" onPress={support} /> : null}
          </Card>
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
          <Card>
            <PhoneField label={s.phone} value={newPhone} onChange={setNewPhone} onSubmit={() => phoneComplete(newPhone) && sendNewPhone(step.r)} />
            <Button title={a.continue} onPress={() => sendNewPhone(step.r)} loading={busy} disabled={!phoneComplete(newPhone) || cooldown > 0} />
            {cooldown > 0 ? <Text style={hint}>{a.resendIn(cooldown)}</Text> : <Text style={hint}>{a.smsRates}</Text>}
          </Card>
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
    <Screen>
      {header}
      <Title sub={sub}>{title}</Title>
      {api.demo ? <Banner text={`${s.demoCodeHint} ${DEMO_CODE}`} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      {body}
    </Screen>
  );
}

const hint = { color: colors.muted, fontSize: 13, textAlign: 'center' as const };

/** Mobile number with a fixed +1 in front, formatted as it is typed. */
export function PhoneField({ label, value, onChange, onSubmit, autoFocus = true }: {
  label: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; autoFocus?: boolean;
}) {
  const intl = value.trim().startsWith('+');
  return (
    <View style={{ marginBottom: space(3) }}>
      <FieldLabel>{label}</FieldLabel>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {!intl ? (
          <View style={{ minHeight: 50, paddingHorizontal: 12, borderRadius: 14, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.bg, justifyContent: 'center' }}>
            <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>🇨🇦 +1</Text>
          </View>
        ) : null}
        <TextInput
          value={value} onChangeText={(v) => onChange(formatPhone(v))} placeholder="819 555-0101" placeholderTextColor={colors.muted}
          keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" autoFocus={autoFocus}
          onSubmitEditing={onSubmit} returnKeyType="next" accessibilityLabel={label}
          style={{ flex: 1, minWidth: 0, borderWidth: 1.5, borderColor: colors.line, borderRadius: 14, paddingHorizontal: 14, minHeight: 50, fontSize: 18, color: colors.ink, backgroundColor: colors.card, letterSpacing: 0.5 }}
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
      <Card>
        <FieldLabel>{a.codeLabel}</FieldLabel>
        <CodeInput value={code} onChange={(v) => { setCode(v); if (bad) setBad(false); }} onComplete={(v) => submit(v)} label={a.codeLabel} error={bad} editable={!dead} />
        {resent ? <Text style={[hint, { color: colors.parcel }]}>{a.resent}</Text> : <Text style={hint}>{a.expires(Math.round(ch.expires_in / 60))}</Text>}
        <Button title={s.verify} onPress={() => submit()} loading={busy} disabled={code.length !== 6 || dead} />
        <Button title={cooldown > 0 ? a.resendIn(cooldown) : a.resend} variant="secondary" onPress={again} disabled={busy || cooldown > 0} />
      </Card>
      <View style={{ gap: 0 }}>
        <TextLink title={changeLabel} onPress={onChange} />
        <TextLink title={a.noCodeTitle} onPress={() => setHelp((h) => !h)} />
        {help ? <Card><Text style={{ color: colors.ink, fontSize: 15, lineHeight: 21 }}>{tips}</Text>{extra}</Card> : null}
      </View>
    </>
  );
}
