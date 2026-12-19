import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Banner, Card, Label, Row, Segmented, colors } from '@transpo/ui';
import { errorText, money, type DriverEarnings } from '@transpo/client';
import { useDriver } from './driver-context';

type Period = 'today' | 'week' | 'month';

/**
 * What the driver earned, taxi rides and deliveries apart: they are paid from two separate Stripe
 * accounts, so each part says which account pays it.
 */
export function Earnings() {
  const { s, api, locale } = useDriver();
  const [data, setData] = useState<DriverEarnings>();
  const [period, setPeriod] = useState<Period>('week');
  const [error, setError] = useState<string>();

  const load = useCallback(() => {
    api.payments.earnings().then((d) => { setData(d); setError(undefined); }).catch((e) => setError(errorText(e, locale)));
  }, [api, locale]);
  // Fresh numbers each time the tab comes back into view (after a trip).
  useFocusEffect(load);

  if (!data && !error) return null;
  return (
    <Card>
      <Label>{s.earningsTitle}</Label>
      <Segmented<Period>
        value={period}
        onChange={setPeriod}
        options={[{ value: 'today', label: s.earningsToday }, { value: 'week', label: s.earningsWeek }, { value: 'month', label: s.earningsMonth }]}
      />
      {error ? <Banner text={error} tone="danger" /> : null}
      {data?.services.map((x) => {
        const p = x[period];
        const taxi = x.service === 'taxi';
        return (
          <View key={x.service} style={{ gap: 6, borderLeftWidth: 4, borderLeftColor: taxi ? colors.taxi : colors.parcel, paddingLeft: 10 }}>
            <Text style={{ fontWeight: '700', fontSize: 16 }}>{taxi ? s.earningsTaxi : s.earningsParcel}</Text>
            {data.separate_accounts && x.stripe_account ? (
              <Text style={{ color: colors.muted }}>{s.earningsPaidFrom(x.account_label ?? (taxi ? s.earningsTaxiAccount : s.earningsParcelAccount))}</Text>
            ) : null}
            <Row label={s.earningsTrips(taxi)} value={String(p.trips)} />
            <Row label={s.earningsCard} value={money(p.card_cents, locale)} strong />
            {p.cash_cents > 0 ? <Row label={s.earningsCash} value={money(p.cash_cents, locale)} /> : null}
            {x.held_cents > 0 ? <Row label={s.payoutsHeld} value={money(x.held_cents, locale)} /> : null}
          </View>
        );
      })}
      {data && !data.separate_accounts && data.services.length > 1 ? <Text style={{ color: colors.muted }}>{s.earningsOneAccount}</Text> : null}
    </Card>
  );
}
