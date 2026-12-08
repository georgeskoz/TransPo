/** Phone + SMS code sign-in, shared by the rider and driver apps. */
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { ApiError, DEMO_CODE, type OtpChallenge, type Strings, type TransPoClient } from '@transpo/client';
import { Banner, Button, Card, Field, Screen, Title, colors } from './index';

export interface SignInProps {
  api: TransPoClient;
  s: Strings;
  subtitle: string;
  locale: 'fr-CA' | 'en-CA';
  onSignedIn: () => void;
  /** Language switch, shown above the form. */
  header?: React.ReactNode;
}

export function SignInScreen({ api, s, subtitle, locale, onSignedIn, header }: SignInProps) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<OtpChallenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const message = (e: unknown) => {
    const key = e instanceof ApiError ? e.code : 'network';
    return (s.authErrors as Record<string, string>)[key] ?? (e instanceof ApiError ? e.message : s.authErrors.network);
  };

  async function send() {
    setBusy(true); setError(undefined);
    try {
      setChallenge(await api.auth.start({ phone }, locale));
      setCode('');
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function verify() {
    if (!challenge) return;
    setBusy(true); setError(undefined);
    try {
      await api.auth.verify(challenge, code, { phone });
      onSignedIn();
    } catch (e) {
      setError(message(e));
      if (e instanceof ApiError && e.code === 'code_expired') setChallenge(undefined);
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      {header}
      <Title sub={subtitle}>{s.signInTitle}</Title>
      {api.demo ? <Banner text={`${s.demoCodeHint} ${DEMO_CODE}`} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      <Card>
        {!challenge ? (
          <>
            <Field
              label={s.phone} placeholder={s.phonePlaceholder} value={phone} onChangeText={setPhone}
              keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" onSubmitEditing={send}
            />
            <Button title={s.sendCode} onPress={send} loading={busy} disabled={phone.replace(/\D/g, '').length < 10} />
          </>
        ) : (
          <>
            <Text style={{ color: colors.muted, marginBottom: 12 }}>{s.codeSentTo} {phone}</Text>
            <Field
              label={s.code} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad" autoComplete="sms-otp" textContentType="oneTimeCode" maxLength={6} autoFocus onSubmitEditing={verify}
            />
            <View style={{ gap: 10 }}>
              <Button title={s.verify} onPress={verify} loading={busy} disabled={code.length !== 6} />
              <Button title={s.resend} variant="secondary" onPress={send} disabled={busy} />
              <Button title={s.changeNumber} variant="secondary" onPress={() => { setChallenge(undefined); setError(undefined); }} disabled={busy} />
            </View>
          </>
        )}
      </Card>
    </Screen>
  );
}
