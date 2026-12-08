import { View, Text } from 'react-native';
import { Card, Divider, Label, Row, Segmented, colors } from '@transpo/ui';
import { km, minutes, money, type QuoteResponse } from '@transpo/client';
import { useApp } from './app-context';

export function TipPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { s } = useApp();
  return (
    <View>
      <Label>{s.tip}</Label>
      <Segmented
        value={String(value)}
        onChange={(v) => onChange(Number(v))}
        options={[{ value: '0', label: s.noTip }, { value: '0.1', label: '10 %' }, { value: '0.15', label: '15 %' }, { value: '0.2', label: '20 %' }]}
      />
    </View>
  );
}

/** Itemised price: fare, surcharges, regulatory fees, each tax line, tip, total. */
export function QuoteSummary({ q }: { q: QuoteResponse }) {
  const { s, locale } = useApp();
  const e = q.estimate;
  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.muted }}>{s.distance}: {km(q.route.distance_m, locale)}</Text>
        <Text style={{ color: colors.muted }}>{s.duration}: {minutes(q.route.duration_s)}</Text>
      </View>
      <Divider />
      <Row label={s.fare} value={money(e.fare_cents, locale)} />
      {e.surcharges.map((x) => <Row key={x.code} label={x.label} value={money(x.amount_cents, locale)} />)}
      {e.fees.map((x) => <Row key={x.code} label={x.label} value={money(x.amount_cents, locale)} />)}
      {e.taxes.filter((x) => x.amount_cents > 0).map((x) => <Row key={x.code} label={x.label} value={money(x.amount_cents, locale)} />)}
      {e.tip_cents > 0 ? <Row label={s.tip} value={money(e.tip_cents, locale)} /> : null}
      <Divider />
      <Row strong label={s.total} value={money(e.total_cents, locale)} />
    </Card>
  );
}
