import { useEffect, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { Button, Card, Label, colors } from '@transpo/ui';
import { errorText, money, type PromoInfo, type QuoteResponse } from '@transpo/client';
import { useApp } from '@/src/app-context';

/**
 * Promo code box for taxi rides and deliveries. The code is checked when applied (and the "about how
 * much off" again with each new estimate); the discount is taken at the end of a trip paid in the app,
 * never more than TransPo's fee. A code made for taxis only is refused on a delivery and the reverse.
 */
export function PromoField({ service, quote, promo, onChange }: {
  service: 'taxi' | 'parcel'; quote?: QuoteResponse; promo?: PromoInfo; onChange: (p: PromoInfo | undefined) => void;
}) {
  const { s, api, locale } = useApp();
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const est = (q?: QuoteResponse) => (q ? { total_cents: q.estimate.total_cents, fee_cents: q.estimate.driver_payout.platform_fee_cents } : {});

  async function apply() {
    if (!text.trim()) return;
    setBusy(true); setError(undefined);
    try { onChange(await api.checkPromo({ code: text, service_type: service, ...est(quote) })); }
    catch (e) { onChange(undefined); setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  // With a new estimate, ask again how much the code takes off.
  useEffect(() => {
    if (!promo || !quote) return;
    api.checkPromo({ code: promo.code, service_type: service, ...est(quote) }).then(onChange).catch(() => undefined);
  }, [quote]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card>
      <Label>{s.promoCode}</Label>
      {promo ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.parcel }}>✓ {s.promoApplied(promo.code)}</Text>
            <Button variant="secondary" title={s.promoRemove} onPress={() => { onChange(undefined); setText(''); }} />
          </View>
          {promo.description ? <Text>{promo.description}</Text> : null}
          <Text style={{ color: colors.muted }}>{promo.estimated_discount_cents != null ? s.promoAbout(money(promo.estimated_discount_cents, locale)) : s.promoCardOnly}</Text>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <TextInput value={text} onChangeText={(v) => { setText(v); setError(undefined); }} placeholder={s.promoCode} accessibilityLabel={s.promoCode}
            autoCapitalize="characters" autoCorrect={false} maxLength={20}
            style={{ flex: 1, minWidth: 0, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 10, fontSize: 15 }} />
          <Button title={s.promoApply} onPress={apply} loading={busy} disabled={!text.trim()} />
        </View>
      )}
      {error ? <Text style={{ color: colors.danger, marginTop: 6 }}>{error}</Text> : null}
    </Card>
  );
}
