import { useCallback, useEffect, useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { Banner, Button, Card, Label, Segmented, colors } from '@transpo/ui';
import { UserMessage, errorText, type PaymentAccount, type PaymentsConfig, type SavedCard, type StripeAccountKey } from '@transpo/client';
import { useApp } from './app-context';
import { addCardWithSheet, nativeCardForm } from './card-form';

const BRAND: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', interac: 'Interac' };

/** "Visa •••• 4242", or "Apple Pay (Visa •••• 4242)" for a card that came from the phone's wallet. */
function cardName(c: SavedCard) {
  const card = `${BRAND[c.brand] ?? c.brand} •••• ${c.last4}`;
  return c.wallet ? `${c.wallet === 'apple_pay' ? 'Apple Pay' : 'Google Pay'} (${card})` : card;
}

/**
 * Saved cards: add (Stripe card sheet), pick the default, remove. When taxi rides and parcel
 * deliveries are paid through two separate Stripe accounts, a card saved in one can't pay in the
 * other, so each account gets its own list.
 */
export function PaymentCards() {
  const { s, api, locale } = useApp();
  const [cfg, setCfg] = useState<PaymentsConfig>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.payments.config().then(setCfg, (e) => setError(errorText(e, locale)));
  }, [api]);

  if (error) return <Card><Banner text={error} tone="danger" /></Card>;
  if (!cfg || !cfg.enabled) return null;
  const accounts: PaymentAccount[] = cfg.accounts?.length
    ? cfg.accounts
    : [{ key: 'taxi', services: ['taxi', 'parcel'], provider: cfg.provider ?? 'fake', publishable_key: cfg.publishable_key, label: null }];
  const split = accounts.length > 1;
  return (
    <>
      {accounts.map((a) => (
        <AccountCards key={a.key} account={split ? a.key : undefined} provider={a.provider} applePay={a.apple_pay}
          title={split ? (a.key === 'parcel' ? s.cardsForDeliveries : s.cardsForRides) : s.paymentMethods}
          note={split && a.key === 'taxi' ? s.cardsTwoAccountsNote : undefined} />
      ))}
    </>
  );
}

export type PayMethod = 'card' | 'cash';

/**
 * Taxi booking: cash to the driver, or a card (added right here when none is saved). Starts on the
 * card when there is one, else on cash, so nobody is stopped for not having a card. Shown only
 * where card payments are on; without them every ride is paid to the driver.
 */
export function PayChoice({ title, value, onChange, onCardReady, cashNote }: {
  title: string; value?: PayMethod; onChange: (v: PayMethod) => void; onCardReady: (ok: boolean) => void; cashNote: string;
}) {
  const { s, api } = useApp();
  const [on, setOn] = useState(false);
  const start = useRef({ value, onChange });
  start.current = { value, onChange };
  useEffect(() => {
    let gone = false;
    (async () => {
      const cfg = await api.payments.config();
      if (!cfg.enabled || gone) return;
      const split = (cfg.accounts?.length ?? 0) > 1;
      const cards = await api.payments.cards(split ? 'taxi' : undefined).catch(() => []);
      if (gone) return;
      setOn(true);
      if (!start.current.value) start.current.onChange(cards.length ? 'card' : 'cash');
    })().catch(() => undefined);
    return () => { gone = true; };
  }, [api]);

  if (!on || !value) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{title}</Text>
      <Segmented<PayMethod> compact value={value} onChange={onChange} options={[{ value: 'cash', label: s.payChoiceCash }, { value: 'card', label: s.payChoiceCard }]} />
      {value === 'cash' ? <Text style={{ color: colors.muted, fontSize: 13 }}>{cashNote}</Text> : <PayLine service="taxi" onReady={onCardReady} />}
    </View>
  );
}

/**
 * The card a trip is paid with (delivery review screen, taxi booking): tap to change it or add one
 * without leaving the order. `onReady(false)` = payments are on and no card is saved yet.
 */
export function PayLine({ service = 'parcel', onReady }: { service?: 'taxi' | 'parcel'; onReady: (ok: boolean) => void }) {
  const { s, api } = useApp();
  const [acct, setAcct] = useState<{ key?: StripeAccountKey; provider: 'stripe' | 'fake'; applePay?: boolean }>();
  const [cards, setCards] = useState<SavedCard[]>();
  const [open, setOpen] = useState(false);
  const ready = useRef(onReady);
  ready.current = onReady;

  // If this can't load, don't block the order: the server still asks for a card when one is needed.
  useEffect(() => {
    let gone = false;
    (async () => {
      const cfg = await api.payments.config();
      if (!cfg.enabled || gone) return;
      const split = (cfg.accounts?.length ?? 0) > 1;
      const a = split ? cfg.accounts!.find((x) => x.services.includes(service)) : undefined;
      const list = await api.payments.cards(a?.key);
      if (!gone) { setAcct({ key: a?.key, provider: a?.provider ?? cfg.provider ?? 'fake', applePay: (a ?? cfg.accounts?.[0])?.apple_pay }); setCards(list); }
    })().catch(() => undefined);
    return () => { gone = true; };
  }, [api, service]);
  useEffect(() => { if (cards) ready.current(cards.length > 0); }, [cards]);

  if (!acct || !cards) return null;
  const c = cards.find((x) => x.is_default) ?? cards[0];
  return (
    <>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Ionicons name="card-outline" size={24} color={c ? colors.brand : colors.danger} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{s.send.payWith}</Text>
            <Text style={{ fontSize: 16, fontWeight: '700', color: c ? colors.ink : colors.danger }}>{c ? cardName(c) : s.send.addCardFirst}</Text>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-forward'} size={20} color={colors.muted} />
        </View>
      </Pressable>
      {open ? (
        <ScrollView style={{ maxHeight: 300 }} keyboardShouldPersistTaps="handled">
          <AccountCards account={acct.key} provider={acct.provider} applePay={acct.applePay} title={s.paymentMethods} onCards={setCards} />
        </ScrollView>
      ) : null}
    </>
  );
}

function AccountCards({ account, provider, applePay, title, note, onCards }: { account?: StripeAccountKey; provider: 'stripe' | 'fake'; applePay?: boolean; title: string; note?: string; onCards?: (c: SavedCard[]) => void }) {
  const { s, api, locale } = useApp();
  const [cards, setList] = useState<SavedCard[]>([]);
  const setCards = useCallback((c: SavedCard[]) => { setList(c); onCards?.(c); }, [onCards]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try { setCards(await api.payments.cards(account)); } catch (e) { setError(errorText(e, locale)); }
  }, [api, account]);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<SavedCard[] | void>) {
    setBusy(true); setError(undefined);
    try { const r = await fn(); if (r) setCards(r); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function add() {
    if (provider !== 'stripe') return run(() => api.payments.addTestCard(undefined, account));
    return run(async () => {
      const r = await addCardWithSheet(await api.payments.setup(account), 'TransPo');
      if (typeof r === 'object') throw new UserMessage(r.error === 'web' ? s.cardsInMobileApp : r.error);
      if (r === 'saved') return api.payments.cards(account);
    });
  }

  return (
    <Card>
      <Label>{title}</Label>
      {note ? <Text style={{ color: colors.muted, fontSize: 13 }}>{note}</Text> : null}
      {cards.length === 0 ? <Text style={{ color: colors.muted }}>{s.noCards}</Text> : null}
      {cards.map((c) => (
        <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 }}>
          <Pressable onPress={() => !c.is_default && run(() => api.payments.setDefault(c.id, account))} disabled={busy} style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, fontWeight: c.is_default ? '700' : '400' }}>
              {cardName(c)}  {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}
            </Text>
            <Text style={{ color: c.is_default ? colors.brand : colors.muted }}>{c.is_default ? s.defaultCard : s.makeDefault}</Text>
          </Pressable>
          <Pressable onPress={() => run(() => api.payments.remove(c.id, account))} disabled={busy} hitSlop={8}>
            <Text style={{ color: colors.danger }}>{s.removeCard}</Text>
          </Pressable>
        </View>
      ))}
      {provider === 'stripe' && !nativeCardForm ? <Banner text={s.cardsInMobileApp} /> : (
        <Button title={provider === 'stripe' ? (applePay && Platform.OS === 'ios' ? s.addCardOrApplePay : s.addCard) : s.addTestCard} onPress={add} loading={busy} variant="secondary" />
      )}
      <Text style={{ color: colors.muted, fontSize: 13 }}>{s.cardSecure}</Text>
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
