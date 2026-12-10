import { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { Banner, Button, Card, Field, Label, Row, colors } from '@transpo/ui';
import { ApiError, errorText, money, type PayoutStatus } from '@transpo/client';
import { useDriver } from './driver-context';

const RETURN_URL = 'transpodriver://payouts';

/** Stripe payout setup (bank account + identity), earnings status, and tax numbers for receipts. */
export function Payouts() {
  const { s, api, locale } = useDriver();
  const [st, setSt] = useState<PayoutStatus | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [gst, setGst] = useState('');
  const [qst, setQst] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const cfg = await api.payments.config();
      setEnabled(cfg.enabled);
      if (cfg.enabled) setSt(await api.payments.payouts());
    } catch (e) { if (!(e instanceof ApiError && e.status === 404)) setError(errorText(e, locale)); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function open(kind: 'onboarding' | 'dashboard') {
    setBusy(true); setError(undefined);
    try {
      const { url } = kind === 'onboarding' ? await api.payments.payoutOnboarding() : await api.payments.payoutDashboard();
      await WebBrowser.openAuthSessionAsync(url, RETURN_URL);
      setSt(await api.payments.refreshPayouts());
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function saveTax() {
    setBusy(true); setError(undefined);
    try {
      const r = await api.payments.setTaxNumbers({ gst_hst_number: gst.trim() || null, qst_number: qst.trim() || null });
      setGst(r.gst_hst_number ?? ''); setQst(r.qst_number ?? ''); setSaved(true);
    } catch (e) { setError(e instanceof ApiError && e.status === 400 ? s.errors.pattern : errorText(e, locale)); } finally { setBusy(false); }
  }

  if (!enabled || api.demo) return null;
  return (
    <Card>
      <Label>{s.payouts}</Label>
      {st?.ready ? <Banner text={s.payoutsReady} /> : <Text style={{ color: colors.muted }}>{s.payoutsHint}</Text>}
      {st ? <Row label={s.payoutsSent} value={money(st.sent_cents, locale)} /> : null}
      {st && st.held_cents > 0 ? <Row label={s.payoutsHeld} value={money(st.held_cents, locale)} strong /> : null}
      {st?.tax_remitter ? (
        <Text style={{ color: colors.muted }}>
          {s.taxMode}{locale === 'fr' ? ' : ' : ': '}{st.tax_remitter === 'agent' ? s.taxModeAgent : st.tax_remitter === 'platform' ? s.taxModePlatform : s.taxModeDriver}
        </Text>
      ) : null}
      {!st?.ready ? (
        <Button title={st?.account ? s.payoutsContinue : s.payoutsSetup} onPress={() => open('onboarding')} loading={busy} />
      ) : (
        <Button title={s.payoutsDashboard} variant="secondary" onPress={() => open('dashboard')} loading={busy} />
      )}
      <Field label={s.gstHstNumber} value={gst} onChangeText={(v) => { setGst(v); setSaved(false); }} autoCapitalize="characters" hint={s.taxNumbersHint} />
      <Field label={s.qstNumber} value={qst} onChangeText={(v) => { setQst(v); setSaved(false); }} autoCapitalize="characters" />
      <Button title={s.save} variant="secondary" onPress={saveTax} disabled={busy || (!gst.trim() && !qst.trim())} />
      {saved ? <Banner text={s.saved} /> : null}
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
