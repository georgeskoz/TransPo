import { View, Text } from 'react-native';
import { Card, Divider, Row, colors } from '@transpo/ui';
import { meterEstimateRange } from '@transpo/pricing';
import { km, lineLabel, minutes, money, type Locale, type QuoteResponse } from '@transpo/client';
import { useApp } from './app-context';

/** The taxi estimate riders see: one price, the low end of the range, e.g. "$30.00". The meter sets the fare. */
export function taxiEstimate(estimateCents: number, locale: Locale): string {
  return money(meterEstimateRange({ total_cents: estimateCents }).low_cents, locale);
}

/**
 * Itemised price: fare, surcharges, regulatory fees, each tax line, tip, total.
 * Taxi: an estimate of the meter, shown as one price, with the card hold; the meter decides the fare.
 * No total row there, so that single price is the only one on the card.
 */
export function QuoteSummary({ q, cash }: { q: QuoteResponse; /** Paid to the driver: nothing is held on a card. */ cash?: boolean }) {
  const { s, locale } = useApp();
  const e = q.estimate;
  const metered = q.pricing?.basis === 'meter';
  return (
    <Card>
      {metered && q.pricing.basis === 'meter' ? (
        <View>
          <Text style={{ color: colors.muted }}>{s.estimatedFare}</Text>
          <Text style={{ fontSize: 28, fontWeight: '800' }}>{money(q.pricing.range.low_cents, locale)}</Text>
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
      {metered
        ? <Text style={{ color: colors.muted, fontSize: 13 }}>{cash ? s.cashToDriver : `${s.holdUpTo} ${money(q.pricing.hold_cents, locale)}.`}</Text>
        : <Row strong label={s.total} value={money(e.total_cents, locale)} />}
    </Card>
  );
}
