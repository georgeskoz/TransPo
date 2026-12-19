import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { Banner, Button, Card, Field, Label, Row, colors } from '@transpo/ui';
import { ApiError, errorText, money, type PayoutAccountStatus, type PayoutStatus, type StripeAccountKey } from '@transpo/client';
import { useDriver } from './driver-context';

const RETURN_URL = 'transpodriver://payouts';

/**
 * Stripe payout setup (bank account + identity) and earnings status. `tax` adds the GST/QST mode and
 * the driver's tax numbers for receipts (Menu > Tax info); `payout = false` shows only that part.
 */
export function Payouts({ payout = true, tax = true }: { payout?: boolean; tax?: boolean } = {}) {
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

  async function open(kind: 'onboarding' | 'dashboard', account?: StripeAccountKey) {
    setBusy(true); setError(undefined);
    try {
      const { url } = kind === 'onboarding' ? await api.payments.payoutOnboarding(account) : await api.payments.payoutDashboard(account);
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

  if (api.demo || (!enabled && payout)) return null;
  // Rides and deliveries may be paid from two separate Stripe accounts: one payout setup each.
  const split = (st?.accounts?.length ?? 0) > 1;
  const one = (a: Pick<PayoutAccountStatus, 'ready' | 'account' | 'sent_cents' | 'held_cents'>, account?: StripeAccountKey, title?: string) => (
    <View key={account ?? 'main'} style={{ gap: 8 }}>
      {title ? <Text style={{ fontWeight: '700' }}>{title}</Text> : null}
      {a.ready ? <Banner text={s.payoutsReady} /> : <Text style={{ color: colors.muted }}>{s.payoutsHint}</Text>}
      <Row label={s.payoutsSent} value={money(a.sent_cents, locale)} />
      {a.held_cents > 0 ? <Row label={s.payoutsHeld} value={money(a.held_cents, locale)} strong /> : null}
      {!a.ready ? (
        <Button title={a.account ? s.payoutsContinue : s.payoutsSetup} onPress={() => open('onboarding', account)} loading={busy} />
      ) : (
        <Button title={s.payoutsDashboard} variant="secondary" onPress={() => open('dashboard', account)} loading={busy} />
      )}
    </View>
  );
  return (
    <Card>
      <Label>{payout ? s.payouts : s.menuTaxInfo}</Label>
      {payout && split ? <Text style={{ color: colors.muted }}>{s.payoutsTwoAccountsNote}</Text> : null}
      {!payout ? null : split
        ? st!.accounts!.map((a) => one(a, a.stripe_account, a.stripe_account === 'parcel' ? s.payoutsForDeliveries : s.payoutsForRides))
        : st ? one(st) : <Text style={{ color: colors.muted }}>{s.payoutsHint}</Text>}
      {tax ? <>
      {st?.tax_remitter ? (
        <Text style={{ color: colors.muted }}>
          {s.taxMode}{locale === 'fr' ? ' : ' : ': '}{st.tax_remitter === 'agent' ? s.taxModeAgent : st.tax_remitter === 'platform' ? s.taxModePlatform : s.taxModeDriver}
        </Text>
      ) : null}
      <Field label={s.gstHstNumber} value={gst} onChangeText={(v) => { setGst(v); setSaved(false); }} autoCapitalize="characters" hint={s.taxNumbersHint} />
      <Field label={s.qstNumber} value={qst} onChangeText={(v) => { setQst(v); setSaved(false); }} autoCapitalize="characters" />
      <Button title={s.save} variant="secondary" onPress={saveTax} disabled={busy || (!gst.trim() && !qst.trim())} />
      {saved ? <Banner text={s.saved} /> : null}
      </> : null}
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
