/**
 * Account tab: the phone number and email, each changed with a code sent to the new one. A confirmed
 * email is what lets someone recover the account after losing their number, so the card nudges for one.
 */
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { type Account, type OtpChallenge, type Strings, type TransPoClient } from '@transpo/client';
import { Banner, Button, Card, Field, Label, colors } from './index';
import { CodeInput, TextLink, describeAuthError, displayPhone, emailLooksValid, phoneComplete, useCountdown } from './auth-parts';
import { PhoneField } from './sign-in';

export interface ContactSettingsProps {
  api: TransPoClient;
  s: Strings;
  locale: 'fr-CA' | 'en-CA';
  account: Account;
  onChanged: (a: Account) => void;
}

type Editing = { k: 'phone' | 'email'; value: string; ch?: OtpChallenge } | null;

export function ContactSettings({ api, s, locale, account, onChanged }: ContactSettingsProps) {
  const a = s.auth;
  const [editing, setEditing] = useState<Editing>(null);
  const [code, setCode] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [cooldownUntil, setCooldownUntil] = useState<number>();
  const cooldown = useCountdown(cooldownUntil);

  const fail = (e: unknown) => {
    const info = describeAuthError(e, s);
    setError(info.text);
    if (info.retryAfter) setCooldownUntil(Date.now() + info.retryAfter * 1000);
    return info;
  };
  const open = (k: 'phone' | 'email') => { setEditing({ k, value: '' }); setCode(''); setError(undefined); setDone(undefined); };

  async function send() {
    if (!editing) return;
    setBusy(true); setError(undefined);
    try {
      const ch = editing.k === 'phone' ? await api.auth.requestPhoneCode(editing.value, locale) : await api.auth.requestEmailCode(editing.value.trim(), locale);
      setEditing({ ...editing, ch }); setCode(''); setBad(false);
      setCooldownUntil(Date.now() + (ch.resend_after ?? 30) * 1000);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function confirm(v = code) {
    if (!editing?.ch || v.length !== 6) return;
    setBusy(true); setError(undefined);
    try {
      const u = editing.k === 'phone'
        ? await api.auth.confirmPhone(editing.ch, v, editing.value)
        : await api.auth.confirmEmail(editing.ch, v, editing.value.trim().toLowerCase());
      onChanged(u);
      setDone(editing.k === 'phone' ? a.phoneUpdated : a.emailUpdated);
      setEditing(null);
    } catch (e) {
      const info = fail(e);
      setBad(true); setCode('');
      if (info.codeDead) setEditing({ ...editing, ch: undefined });
    } finally { setBusy(false); }
  }

  const ready = editing ? (editing.k === 'phone' ? phoneComplete(editing.value) : emailLooksValid(editing.value)) : false;

  return (
    <Card>
      <Label>{a.contactTitle}</Label>
      {done ? <Banner text={done} /> : null}
      <Line label={a.mobile} value={account.phone ? displayPhone(account.phone) : '—'} />
      {editing?.k !== 'phone' ? <TextLink align="left" title={a.changePhone} onPress={() => open('phone')} /> : null}
      <Line
        label={s.auth.email} value={account.email ?? a.noEmail}
        badge={account.email ? (account.email_verified ? `✓ ${a.emailConfirmed}` : a.notConfirmed) : undefined} ok={!!account.email_verified}
      />
      {!account.email_verified && !editing ? <Text style={{ color: colors.muted, fontSize: 13 }}>{a.recoveryHint}</Text> : null}
      {editing?.k !== 'email' ? <TextLink align="left" title={account.email ? a.change : a.addEmail} onPress={() => open('email')} /> : null}

      {editing ? (
        <View style={{ gap: 8, marginTop: 4 }}>
          {error ? <Banner tone="danger" text={error} /> : null}
          {!editing.ch ? (
            <>
              {editing.k === 'phone' ? (
                <PhoneField label={a.newPhoneTitle} value={editing.value} onChange={(v) => setEditing({ ...editing, value: v })} />
              ) : (
                <Field
                  label={a.email} placeholder={a.emailPlaceholder} value={editing.value} onChangeText={(v) => setEditing({ ...editing, value: v })}
                  keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" autoFocus
                />
              )}
              {editing.k === 'phone' ? <Text style={{ color: colors.muted, fontSize: 13 }}>{a.newPhoneHint}</Text> : null}
              <Button title={cooldown > 0 ? a.resendIn(cooldown) : a.sendCode} onPress={send} loading={busy} disabled={!ready || cooldown > 0} />
            </>
          ) : (
            <>
              <Text style={{ color: colors.muted, fontSize: 14 }}>
                {editing.k === 'phone' ? a.codeSentSms(displayPhone(editing.value)) : a.codeSentEmail(editing.value.trim())}
              </Text>
              <CodeInput value={code} onChange={(v) => { setCode(v); setBad(false); }} onComplete={(v) => confirm(v)} label={a.codeLabel} error={bad} />
              <Button title={a.confirm} onPress={() => confirm()} loading={busy} disabled={code.length !== 6} />
              <TextLink title={cooldown > 0 ? a.resendIn(cooldown) : a.resend} onPress={send} disabled={busy || cooldown > 0} />
            </>
          )}
          <TextLink title={a.cancel} onPress={() => { setEditing(null); setError(undefined); }} />
        </View>
      ) : null}
    </Card>
  );
}

function Line({ label, value, badge, ok }: { label: string; value: string; badge?: string; ok?: boolean }) {
  return (
    <View style={{ paddingTop: 4 }}>
      <Text style={{ fontSize: 13, color: colors.muted }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ fontSize: 16, color: colors.ink, flexShrink: 1 }} numberOfLines={1}>{value}</Text>
        {badge ? <Text style={{ fontSize: 13, fontWeight: '700', color: ok ? colors.parcel : colors.muted }}>{badge}</Text> : null}
      </View>
    </View>
  );
}
