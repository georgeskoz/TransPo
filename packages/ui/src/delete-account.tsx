/**
 * "Delete my account", shared by the rider and driver apps (App Store 5.1.1(v), Google Play).
 * Explains what is erased and what is kept, shows anything that blocks deletion, then confirms with a
 * fresh code sent to the account's own phone before deleting. Deleting signs the app out.
 */
import React, { useState } from 'react';
import { Text } from 'react-native';
import { ApiError, DEMO_CODE, errorText, money, type DeletionBlocker, type DeletionStatus, type Locale, type OtpChallenge, type Strings, type TransPoClient } from '@transpo/client';
import { Banner, Button, Card, Field, Label, colors } from './index';

export interface DeleteAccountProps {
  api: TransPoClient;
  s: Strings;
  locale: Locale;
  /** Driver app: also mention documents and payouts. */
  driver?: boolean;
  /** Called after the account is deleted (the session is already gone). */
  onDeleted?: () => void | Promise<void>;
}

export function DeleteAccount({ api, s, locale, driver, onDeleted }: DeleteAccountProps) {
  const d = s.del;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<DeletionStatus>();
  const [challenge, setChallenge] = useState<OtpChallenge & { destination?: string }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [blockers, setBlockers] = useState<DeletionBlocker[]>([]);

  const message = (e: unknown) => {
    const key = e instanceof ApiError ? e.code : 'network';
    return (d.errors as Record<string, string>)[key] ?? (e instanceof ApiError ? errorText(e, locale) : d.errors.network);
  };
  const blockerText = (b: DeletionBlocker) =>
    b.code === 'unpaid_payouts' ? d.blockers.unpaid_payouts(money(b.amount_cents, locale)) : d.blockers[b.code];

  async function start() {
    setOpen(true); setBusy(true); setError(undefined);
    try {
      const st = await api.auth.deletionStatus();
      setStatus(st);
      setBlockers(st.blockers);
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function sendCode() {
    setBusy(true); setError(undefined);
    try {
      setChallenge(await api.auth.requestDeletionCode(locale === 'en' ? 'en-CA' : 'fr-CA'));
      setCode('');
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!challenge) return;
    setBusy(true); setError(undefined);
    try {
      await api.auth.deleteAccount(challenge, code);
      await onDeleted?.();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'cannot_delete_yet') setBlockers((e.body?.blockers as DeletionBlocker[]) ?? []);
      else setError(message(e));
      if (e instanceof ApiError && e.code === 'code_expired') setChallenge(undefined);
      setBusy(false);
    }
  }

  function cancel() {
    setOpen(false); setChallenge(undefined); setCode(''); setError(undefined); setBlockers([]);
  }

  if (!open) return <Button title={d.open} variant="secondary" onPress={start} accessibilityHint={d.intro} />;

  return (
    <Card>
      <Label>{d.title}</Label>
      <Text style={{ fontSize: 15, color: colors.ink }}>{d.intro}</Text>
      {driver ? <Text style={{ fontSize: 15, color: colors.ink }}>{d.introDriver}</Text> : null}
      <Text style={{ fontSize: 14, color: colors.muted }}>{d.kept(status?.retention_years ?? 6)}</Text>
      {error ? <Banner tone="danger" text={error} /> : null}
      {blockers.length ? <Banner tone="warn" text={[d.blocked, ...blockers.map((b) => `• ${blockerText(b)}`)].join('\n')} /> : null}
      {status && !blockers.length && !challenge ? (
        <Button title={d.sendCode} variant="danger" onPress={sendCode} loading={busy} />
      ) : null}
      {challenge && !blockers.length ? (
        <>
          <Text style={{ fontSize: 14, color: colors.muted }}>
            {d.codeSentTo} {challenge.destination || status?.confirm_by?.destination}{api.demo ? ` (${DEMO_CODE})` : ''}
          </Text>
          <Field
            label={d.code} value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6}
            autoComplete="one-time-code" textContentType="oneTimeCode"
          />
          <Button title={d.confirm} variant="danger" onPress={confirm} loading={busy} disabled={code.trim().length !== 6} />
        </>
      ) : null}
      <Button title={d.cancel} variant="secondary" onPress={cancel} disabled={busy} />
    </Card>
  );
}
