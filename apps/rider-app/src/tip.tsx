import { useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Button, Field, Label, Row, Segmented, colors } from '@transpo/ui';
import { errorText, money } from '@transpo/client';
import { useApp } from './app-context';

type Choice = '0' | '0.1' | '0.15' | '0.2' | 'custom';

/** The API's tip bounds (POST /v1/trips/:id/tip). */
export const TIP_MIN_CENTS = 100;
export const TIP_MAX_CENTS = 20_000;

/** Tip in cents for a percentage of the final fare (never under the $1 minimum), or a typed dollar amount. */
export function tipCents(choice: Choice, fareCents: number, custom: string): number {
  if (choice === '0') return 0;
  if (choice === 'custom') {
    const dollars = Number(custom.replace(',', '.').replace(/[^0-9.]/g, ''));
    return Number.isFinite(dollars) ? Math.round(dollars * 100) : 0;
  }
  return Math.max(TIP_MIN_CENTS, Math.round(fareCents * Number(choice)));
}

/**
 * After the ride: the rider sees what the meter charged and may add a tip (none, 10/15/20 %, or
 * their own amount). The tip is charged to the card on file, after the fare; it goes to the
 * driver in full. Rides paid outside the app (cash) never show this.
 */
export function TipPrompt({ tripId, fareCents, onTipped }: { tripId: string; fareCents: number; onTipped?: () => void }) {
  const { s, api, locale } = useApp();
  const [choice, setChoice] = useState<Choice>('0.15');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [error, setError] = useState<string>();
  const cents = tipCents(choice, fareCents, custom);

  async function send() {
    if (cents < TIP_MIN_CENTS || cents > TIP_MAX_CENTS) { setError(s.tipMinimum); return; }
    setBusy(true); setError(undefined);
    try {
      await api.payments.tip(tripId, cents);
      setDone(`${s.tipSent} ${money(cents, locale)}`);
      onTipped?.();
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  if (done) return <Banner text={done} />;
  return (
    <View style={{ gap: 8 }}>
      <Label>{s.tipPrompt}</Label>
      <Segmented<Choice>
        value={choice}
        onChange={(v) => { setChoice(v); setError(undefined); }}
        options={[
          { value: '0', label: s.noTip }, { value: '0.1', label: '10 %' }, { value: '0.15', label: '15 %' },
          { value: '0.2', label: '20 %' }, { value: 'custom', label: s.customTip },
        ]}
      />
      {choice === 'custom' ? (
        <Field label={s.customTipPlaceholder} value={custom} onChangeText={setCustom} keyboardType="decimal-pad" placeholder="5,00" />
      ) : null}
      {cents > 0 ? (
        <>
          <Row label={s.tipAmount} value={money(cents, locale)} />
          <Row label={s.total} value={money(fareCents + cents, locale)} strong />
        </>
      ) : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      {choice === '0' ? (
        <Button title={s.noTipThanks} variant="secondary" onPress={() => setDone(s.tipSkipped)} />
      ) : (
        <Button title={`${s.tipConfirm} ${cents > 0 ? money(cents, locale) : ''}`.trim()} onPress={send} loading={busy} disabled={cents <= 0} />
      )}
      <Text style={{ fontSize: 12, color: colors.muted }}>{s.finalFareNote}</Text>
    </View>
  );
}
