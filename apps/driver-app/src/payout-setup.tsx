import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Label, Row, colors } from '@transpo/ui';
import {
  ApiError, errorText, money,
  type PayoutAccountStatus, type PayoutDestination, type PayoutStatus, type StripeAccountKey, type Strings,
} from '@transpo/client';
import { useDriver } from './driver-context';

const RETURN_URL = 'transpodriver://payouts';

type Method = 'bank_account' | 'card';
type Acct = Pick<PayoutAccountStatus, 'ready' | 'account' | 'sent_cents' | 'held_cents' | 'destination'>;
type State = 'active' | 'none' | 'unfinished' | 'needs_info';

/** Where the setup of one payout account stands. */
export function payoutState(a: Acct): State {
  if (a.ready) return a.account?.requirements_due.length ? 'needs_info' : 'active';
  if (!a.account) return 'none';
  return a.account.details_submitted ? 'needs_info' : 'unfinished';
}

export function destinationText(d: PayoutDestination, s: Strings) {
  return d.kind === 'card' ? s.payDestinationCard(d.name, d.last4) : s.payDestinationBank(d.name, d.last4);
}

/**
 * Menu > Payouts: where the driver gets paid. They pick a bank account (recommended) or a Canadian
 * Visa/Mastercard debit card, then add it and verify their identity in Stripe's hosted form (Stripe
 * Connect can't pay out to credit cards). Once set up: where the money goes (bank or card, last 4),
 * what was paid and what waits, and a link to their Stripe space to change it or see the history.
 * Drivers paid by two Stripe accounts (rides, deliveries) set up each one.
 */
export function PayoutSetup() {
  const { s, api, locale } = useDriver();
  const [st, setSt] = useState<PayoutStatus | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const cfg = await api.payments.config();
      setEnabled(cfg.enabled);
      if (cfg.enabled) setSt(await api.payments.payouts());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setEnabled(false);
      else setError(errorText(e, locale));
    }
  }, [api, locale]);
  useEffect(() => { void load(); }, [load]);

  async function open(kind: 'onboarding' | 'dashboard', account?: StripeAccountKey) {
    setError(undefined); setInfo(undefined);
    if (api.demo) { setInfo(s.payDemo); return; }
    setBusy(true);
    try {
      const { url } = kind === 'onboarding' ? await api.payments.payoutOnboarding(account) : await api.payments.payoutDashboard(account);
      await WebBrowser.openAuthSessionAsync(url, RETURN_URL);
      setSt(await api.payments.refreshPayouts());
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  const split = (st?.accounts?.length ?? 0) > 1;
  const list: { acct: Acct; key?: StripeAccountKey; title?: string }[] = !st ? [] : split
    ? st.accounts!.map((a) => ({ acct: a, key: a.stripe_account, title: a.stripe_account === 'parcel' ? s.payoutsForDeliveries : s.payoutsForRides }))
    : [{ acct: st }];

  return (
    <>
      <Card>
        <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{s.payGetPaidTitle}</Text>
        <Text style={{ color: colors.muted }}>{s.payGetPaidIntro}</Text>
        {split ? <Text style={{ color: colors.muted }}>{s.payoutsTwoAccountsNote}</Text> : null}
      </Card>

      {enabled === false ? (
        <>
          <Banner tone="warn" text={s.payOff} />
          <MethodPicker value={null} onChange={() => {}} disabled />
        </>
      ) : null}

      {list.map(({ acct, key, title }) => (
        <AccountCard key={key ?? 'main'} acct={acct} title={title} busy={busy}
          onSetup={() => { void open('onboarding', key); }}
          onManage={() => { void open('dashboard', key); }} />
      ))}

      {st?.cash_due_cents ? (
        <Card>
          <Row label={s.payoutsCashDue} value={money(st.cash_due_cents, locale)} strong />
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.payoutsCashDueHint}</Text>
        </Card>
      ) : null}

      {info ? <Banner text={info} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      {enabled !== false ? <Button title={s.refresh} variant="secondary" onPress={() => { void load(); }} disabled={busy} /> : null}

      <Text style={{ color: colors.muted, fontSize: 13, textAlign: 'center' }}>{s.payPrivacy}</Text>
    </>
  );
}

function AccountCard({ acct, title, busy, onSetup, onManage }: { acct: Acct; title?: string; busy: boolean; onSetup: () => void; onManage: () => void }) {
  const { s, locale } = useDriver();
  const [method, setMethod] = useState<Method>(acct.destination?.kind ?? 'bank_account');
  const state = payoutState(acct);
  const label = { active: s.payStatusActive, none: s.payStatusNone, unfinished: s.payStatusUnfinished, needs_info: s.payStatusNeedsInfo }[state];
  const tone = state === 'active' ? colors.parcel : state === 'needs_info' ? colors.danger : colors.muted;
  const setUp = state === 'active' || (state === 'needs_info' && !!acct.account?.details_submitted);

  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Label>{title ?? s.payouts}</Label>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone }} />
          <Text style={{ color: tone, fontWeight: '700' }}>{label}</Text>
        </View>
      </View>

      {acct.destination ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Ionicons name={acct.destination.kind === 'card' ? 'card-outline' : 'business-outline'} size={22} color={colors.ink} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{s.payPaidTo}</Text>
            <Text style={{ color: colors.ink, fontWeight: '700', fontSize: 16 }}>{destinationText(acct.destination, s)}</Text>
          </View>
        </View>
      ) : null}

      {state === 'needs_info' ? <Banner tone="warn" text={s.payNeedsInfo} /> : null}

      <Row label={s.payoutsSent} value={money(acct.sent_cents, locale)} />
      {acct.held_cents > 0 ? <Row label={s.payoutsHeld} value={money(acct.held_cents, locale)} strong /> : null}

      {setUp ? (
        <>
          {state === 'needs_info' ? <Button title={s.payFinishStripe} onPress={onSetup} loading={busy} /> : null}
          <Button title={s.payChange} variant="secondary" onPress={onManage} loading={busy} />
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.payChangeHint}</Text>
          <Button title={s.payHistory} variant="secondary" onPress={onManage} disabled={busy} />
        </>
      ) : (
        <>
          <MethodPicker value={method} onChange={setMethod} />
          <Text style={{ color: colors.muted }}>{method === 'card' ? s.payStepsCard : s.payStepsBank}</Text>
          <Button title={state === 'unfinished' ? s.payFinishStripe : s.payContinueStripe} onPress={onSetup} loading={busy} />
        </>
      )}
    </Card>
  );
}

/** Bank account (recommended) or debit card: which one to pick in Stripe's form, and what each needs. */
function MethodPicker({ value, onChange, disabled }: { value: Method | null; onChange: (m: Method) => void; disabled?: boolean }) {
  const { s } = useDriver();
  const opts: { m: Method; icon: React.ComponentProps<typeof Ionicons>['name']; title: string; hint: string; tag?: string }[] = [
    { m: 'bank_account', icon: 'business-outline', title: s.payBankTitle, hint: s.payBankHint, tag: s.payBankTag },
    { m: 'card', icon: 'card-outline', title: s.payCardTitle, hint: s.payCardHint },
  ];
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontWeight: '700', color: colors.ink }}>{s.payChooseMethod}</Text>
      {opts.map((o) => {
        const on = value === o.m;
        return (
          <Pressable key={o.m} disabled={disabled} onPress={() => onChange(o.m)}
            accessibilityRole="radio" accessibilityState={{ selected: on, disabled }} accessibilityLabel={o.title}
            style={{
              flexDirection: 'row', gap: 12, padding: 12, borderRadius: 12, borderWidth: on ? 2 : 1,
              borderColor: on ? colors.brand : colors.line, backgroundColor: on ? colors.brandSoft : colors.card,
              opacity: disabled ? 0.7 : 1,
            }}>
            <Ionicons name={o.icon} size={24} color={on ? colors.brand : colors.ink} />
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text style={{ fontWeight: '700', fontSize: 16, color: colors.ink }}>{o.title}</Text>
                {o.tag ? (
                  <Text style={{ fontSize: 12, fontWeight: '700', color: colors.brand, backgroundColor: colors.brandSoft, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' }}>{o.tag}</Text>
                ) : null}
              </View>
              <Text style={{ color: colors.muted }}>{o.hint}</Text>
            </View>
            {!disabled ? <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={22} color={on ? colors.brand : colors.muted} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Earnings tab: one line on where the money goes, and a link to Menu > Payouts. */
export function PayoutSummary() {
  const { s, api, locale } = useDriver();
  const [st, setSt] = useState<PayoutStatus | null>(null);
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    (async () => {
      try {
        const cfg = await api.payments.config();
        setEnabled(cfg.enabled);
        if (cfg.enabled) setSt(await api.payments.payouts());
      } catch { setEnabled(false); }
    })();
  }, [api]);

  const all: Acct[] = st ? (st.accounts?.length ? st.accounts : [st]) : [];
  const active = all.length > 0 && all.every((a) => payoutState(a) === 'active');
  const held = all.reduce((n, a) => n + a.held_cents, 0);
  const dest = all.find((a) => a.destination)?.destination;
  const line = !enabled ? s.payStatusNone : active && dest ? destinationText(dest, s) : active ? s.payStatusActive : all.some((a) => payoutState(a) === 'needs_info') ? s.payStatusNeedsInfo : s.payStatusNone;

  return (
    <Pressable onPress={() => router.push('/payouts')} accessibilityRole="button" accessibilityLabel={s.payouts}>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Ionicons name={dest?.kind === 'card' ? 'card-outline' : 'business-outline'} size={24} color={colors.ink} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '700', fontSize: 16, color: colors.ink }}>{s.payouts}</Text>
            <Text style={{ color: active ? colors.muted : colors.danger }}>{line}</Text>
            {held > 0 ? <Text style={{ color: colors.muted }}>{s.payoutsHeld}{locale === 'fr' ? ' : ' : ': '}{money(held, locale)}</Text> : null}
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.muted} />
        </View>
      </Card>
    </Pressable>
  );
}
