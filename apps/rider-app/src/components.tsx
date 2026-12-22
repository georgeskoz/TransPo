import { View, Text } from 'react-native';
import { Card, Divider, Row, colors } from '@transpo/ui';
import { meterEstimateRange } from '@transpo/pricing';
import { km, lineLabel, minutes, money, type Locale, type QuoteResponse } from '@transpo/client';
import { useApp } from './app-context';

/** A taxi estimate as the range shown before booking, e.g. "$30.00 – $37.00": the meter sets the fare. */
export function fareRange(estimateCents: number, locale: Locale): string {
  const r = meterEstimateRange({ total_cents: estimateCents });
  return `${money(r.low_cents, locale)} – ${money(r.high_cents, locale)}`;
}

/**
 * Itemised price: fare, surcharges, regulatory fees, each tax line, tip, total.
 * Taxi: an estimate of the meter, shown as a range, with the card hold; the meter decides the fare.
 */
export function QuoteSummary({ q }: { q: QuoteResponse }) {
  const { s, locale } = useApp();
  const e = q.estimate;
  const metered = q.pricing?.basis === 'meter';
  return (
    <Card>
      {metered && q.pricing.basis === 'meter' ? (
        <View>
          <Text style={{ color: colors.muted }}>{s.estimatedFare}</Text>
          <Text style={{ fontSize: 28, fontWeight: '800' }}>{money(q.pricing.range.low_cents, locale)} – {money(q.pricing.range.high_cents, locale)}</Text>
          <Text style={{ color: colors.muted }}>{s.meterFareNote}</Text>
          <Divider />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.muted }}>{s.distance}: {km(q.route.distance_m, locale)}</Text>
        <Text style={{ color: colors.muted }}>{s.duration}: {minutes(q.route.duration_s)}</Text>
      </View>
      <Divider />
      <Row label={s.fare} value={money(e.fare_cents, locale)} />
      {e.surcharges.map((x) => <Row key={x.code} label={lineLabel(x.code, x.label, locale)} value={money(x.amount_cents, locale)} />)}
      {e.fees.map((x) => <Row key={x.code} label={lineLabel(x.code, x.label, locale)} value={money(x.amount_cents, locale)} />)}
      {e.taxes.filter((x) => x.amount_cents > 0).map((x) => <Row key={x.code} label={lineLabel(x.code, x.label, locale)} value={money(x.amount_cents, locale)} />)}
      {e.tip_cents > 0 ? <Row label={s.tip} value={money(e.tip_cents, locale)} /> : null}
      {q.out_of_city_charge_cents ? (
        <>
          <Row label={s.outOfCityCharge} value={`+ ${money(q.out_of_city_charge_cents, locale)}`} />
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.outOfCityMayApply}</Text>
        </>
      ) : null}
      <Divider />
      <Row strong label={metered ? `${s.total} (${s.estimate.toLowerCase()})` : s.total} value={money(e.total_cents, locale)} />
      {metered ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.holdUpTo} {money(q.pricing.hold_cents, locale)}.</Text> : null}
    </Card>
  );
}
