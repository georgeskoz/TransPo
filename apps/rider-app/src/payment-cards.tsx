import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Banner, Button, Card, Label, colors } from '@transpo/ui';
import { UserMessage, errorText, type PaymentAccount, type PaymentsConfig, type SavedCard, type StripeAccountKey } from '@transpo/client';
import { useApp } from './app-context';
import { addCardWithSheet, nativeCardForm } from './card-form';

const BRAND: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', interac: 'Interac' };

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
        <AccountCards key={a.key} account={split ? a.key : undefined} provider={a.provider}
          title={split ? (a.key === 'parcel' ? s.cardsForDeliveries : s.cardsForRides) : s.paymentMethods}
          note={split && a.key === 'taxi' ? s.cardsTwoAccountsNote : undefined} />
      ))}
    </>
  );
}

function AccountCards({ account, provider, title, note }: { account?: StripeAccountKey; provider: 'stripe' | 'fake'; title: string; note?: string }) {
  const { s, api, locale } = useApp();
  const [cards, setCards] = useState<SavedCard[]>([]);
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
              {BRAND[c.brand] ?? c.brand} •••• {c.last4}  {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}
            </Text>
            <Text style={{ color: c.is_default ? colors.brand : colors.muted }}>{c.is_default ? s.defaultCard : s.makeDefault}</Text>
          </Pressable>
          <Pressable onPress={() => run(() => api.payments.remove(c.id, account))} disabled={busy} hitSlop={8}>
            <Text style={{ color: colors.danger }}>{s.removeCard}</Text>
          </Pressable>
        </View>
      ))}
      {provider === 'stripe' && !nativeCardForm ? <Banner text={s.cardsInMobileApp} /> : (
        <Button title={provider === 'stripe' ? s.addCard : s.addTestCard} onPress={add} loading={busy} variant="secondary" />
      )}
      <Text style={{ color: colors.muted, fontSize: 13 }}>{s.cardSecure}</Text>
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
