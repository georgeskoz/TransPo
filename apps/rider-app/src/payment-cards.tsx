import { useCallback, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Banner, Button, Card, Label, colors } from '@transpo/ui';
import { UserMessage, errorText, type PaymentsConfig, type SavedCard } from '@transpo/client';
import { useApp } from './app-context';
import { addCardWithSheet, nativeCardForm } from './card-form';

const BRAND: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', interac: 'Interac' };

/** Saved cards: add (Stripe card sheet), pick the default, remove. */
export function PaymentCards() {
  const { s, api, locale } = useApp();
  const [cfg, setCfg] = useState<PaymentsConfig>();
  const [cards, setCards] = useState<SavedCard[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      const c = await api.payments.config();
      setCfg(c);
      if (c.enabled) setCards(await api.payments.cards());
    } catch (e) { setError(errorText(e, locale)); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<SavedCard[] | void>) {
    setBusy(true); setError(undefined);
    try { const r = await fn(); if (r) setCards(r); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function add() {
    if (cfg?.provider !== 'stripe') return run(() => api.payments.addTestCard());
    return run(async () => {
      const r = await addCardWithSheet(await api.payments.setup(), 'TransPo');
      if (typeof r === 'object') throw new UserMessage(r.error === 'web' ? s.cardsInMobileApp : r.error);
      if (r === 'saved') return api.payments.cards();
    });
  }

  if (cfg && !cfg.enabled) return null;
  return (
    <Card>
      <Label>{s.paymentMethods}</Label>
      {cards.length === 0 ? <Text style={{ color: colors.muted }}>{s.noCards}</Text> : null}
      {cards.map((c) => (
        <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 }}>
          <Pressable onPress={() => !c.is_default && run(() => api.payments.setDefault(c.id))} disabled={busy} style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, fontWeight: c.is_default ? '700' : '400' }}>
              {BRAND[c.brand] ?? c.brand} •••• {c.last4}  {String(c.exp_month).padStart(2, '0')}/{String(c.exp_year).slice(-2)}
            </Text>
            <Text style={{ color: c.is_default ? colors.brand : colors.muted }}>{c.is_default ? s.defaultCard : s.makeDefault}</Text>
          </Pressable>
          <Pressable onPress={() => run(() => api.payments.remove(c.id))} disabled={busy} hitSlop={8}>
            <Text style={{ color: colors.danger }}>{s.removeCard}</Text>
          </Pressable>
        </View>
      ))}
      {cfg?.provider === 'stripe' && !nativeCardForm ? <Banner text={s.cardsInMobileApp} /> : (
        <Button title={cfg?.provider === 'stripe' ? s.addCard : s.addTestCard} onPress={add} loading={busy} variant="secondary" />
      )}
      <Text style={{ color: colors.muted, fontSize: 13 }}>{s.cardSecure}</Text>
      {error ? <Banner text={error} tone="danger" /> : null}
    </Card>
  );
}
