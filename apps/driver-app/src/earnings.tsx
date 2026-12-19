import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Banner, Button, Card, Label, Row, Segmented, colors } from '@transpo/ui';
import { errorText, km, money, type DriverEarnings, type DriverTripItem, type DriverTrips } from '@transpo/client';
import { useDriver } from './driver-context';

export type Period = 'today' | 'week' | 'month';

/**
 * Earnings tab (like the Uber driver app): the total for today / this week / this month, the last
 * 7 days as bars, taxi rides and deliveries apart (paid from two separate Stripe accounts, each says
 * which one), then the latest trips with what each one paid.
 */
export function EarningsTab() {
  const { s, api, locale } = useDriver();
  const [data, setData] = useState<DriverEarnings>();
  const [list, setList] = useState<DriverTrips>();
  const [period, setPeriod] = useState<Period>('week');
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(true);
  const [busy, setBusy] = useState(false);

  // Fresh numbers each time the tab comes back into view (after a trip).
  useFocusEffect(useCallback(() => {
    api.payments.earnings().then((d) => { setData(d); setError(undefined); }).catch((e) => setError(errorText(e, locale)));
    api.payments.trips({ limit: 20 }).then((t) => { setList(t); setMore(t.trips.length >= 20); }).catch((e) => setError(errorText(e, locale)));
  }, [api, locale]));

  async function loadMore() {
    const last = list?.trips[list.trips.length - 1];
    if (!list || !last) return;
    setBusy(true);
    try {
      const t = await api.payments.trips({ limit: 20, before: last.ended_at });
      setList({ ...list, trips: [...list.trips, ...t.trips.filter((x) => !list.trips.some((y) => y.id === x.id))] });
      setMore(t.trips.length >= 20);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  const sum = (k: 'card_cents' | 'cash_cents' | 'trips') => (data?.services ?? []).reduce((a, x) => a + x[period][k], 0);
  const total = sum('card_cents') + sum('cash_cents');

  return (
    <>
      <Card>
        <Segmented<Period>
          value={period}
          onChange={setPeriod}
          options={[{ value: 'today', label: s.earningsToday }, { value: 'week', label: s.earningsWeek }, { value: 'month', label: s.earningsMonth }]}
        />
        <View style={{ alignItems: 'center', gap: 2, paddingVertical: 6 }}>
          <Text style={{ color: colors.muted, fontWeight: '600' }}>{s.earningsTotal}</Text>
          <Text style={{ fontSize: 40, fontWeight: '900', color: colors.ink }} accessibilityRole="header">{data ? money(total, locale) : '…'}</Text>
          {data ? <Text style={{ color: colors.muted }}>{`${sum('trips')} · ${s.earningsCash} ${money(sum('cash_cents'), locale)}`}</Text> : null}
        </View>
        {error ? <Banner text={error} tone="danger" /> : null}
      </Card>

      {list?.days.length ? <WeekBars days={list.days} /> : null}

      {data?.services.length ? (
        <Card>
          <Label>{s.earningsByService}</Label>
          {data.services.map((x) => {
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
          {!data.separate_accounts && data.services.length > 1 ? <Text style={{ color: colors.muted }}>{s.earningsOneAccount}</Text> : null}
        </Card>
      ) : null}

      <Card>
        <Label>{s.recentTrips}</Label>
        {list && !list.trips.length ? <Text style={{ color: colors.muted }}>{s.noTripsYet}</Text> : null}
        {list?.trips.map((t) => <TripLine key={t.id} t={t} />)}
        {list && more && list.trips.length ? <Button variant="secondary" title={s.loadMore} onPress={loadMore} loading={busy} /> : null}
      </Card>
    </>
  );
}

/** The last 7 days as bars (card + cash), today on the right; tap a bar to read its amount. */
function WeekBars({ days }: { days: DriverTrips['days'] }) {
  const { s, locale } = useDriver();
  const [picked, setPicked] = useState(days.length - 1);
  const value = (d: DriverTrips['days'][number]) => d.card_cents + d.cash_cents;
  const max = Math.max(1, ...days.map(value));
  const sel = days[picked] ?? days[days.length - 1]!;
  const label = (iso: string, long = false) => new Date(`${iso}T12:00:00`).toLocaleDateString(locale === 'fr' ? 'fr-CA' : 'en-CA', long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'narrow' });
  return (
    <Card>
      <Label>{s.earningsLast7}</Label>
      <Text style={{ fontSize: 16, fontWeight: '700' }}>{`${label(sel.day, true)} · ${money(value(sel), locale)} · ${sel.trips}`}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, height: 120 }}>
        {days.map((d, i) => (
          <Pressable key={d.day} onPress={() => setPicked(i)} style={{ flex: 1, alignItems: 'center', gap: 4, height: '100%', justifyContent: 'flex-end' }}
            accessibilityRole="button" accessibilityLabel={`${label(d.day, true)}: ${money(value(d), locale)}`}>
            <View style={{ width: '100%', borderRadius: 6, minHeight: 3, height: `${Math.round((value(d) / max) * 85)}%`,
              backgroundColor: i === picked ? colors.brand : '#93A5CF' }} />
            <Text style={{ color: i === picked ? colors.ink : colors.muted, fontWeight: i === picked ? '800' : '500' }}>{label(d.day)}</Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

function TripLine({ t }: { t: DriverTripItem }) {
  const { s, locale } = useDriver();
  const taxi = t.service_type === 'taxi';
  const when = new Date(t.ended_at).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const paid = t.card_cents + t.cash_cents;
  const cancelled = t.status === 'cancelled';
  return (
    <View style={{ flexDirection: 'row', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.line }}>
      <View style={{ width: 4, borderRadius: 2, backgroundColor: taxi ? colors.taxi : colors.parcel }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontWeight: '700' }}>{`${taxi ? s.taxi : s.parcel} · ${when}`}</Text>
        {t.dropoff_address ? <Text style={{ color: colors.muted }} numberOfLines={1}>{t.dropoff_address}</Text> : null}
        <Text style={{ color: colors.muted }}>
          {cancelled ? s.tripCancelled : [t.distance_m > 0 ? km(t.distance_m, locale) : null, t.payment_method === 'cash' ? s.paidCash : s.paidCard,
            t.tip_cents > 0 ? s.tipIncluded(money(t.tip_cents, locale)) : null].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <Text style={{ fontSize: 17, fontWeight: '800', color: cancelled && !paid ? colors.muted : colors.ink }}>{money(paid, locale)}</Text>
    </View>
  );
}
