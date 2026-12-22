import { useCallback, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Banner, Button, Card, Row, Screen, Segmented, colors } from '@transpo/ui';
import { errorText, money, type DriverTripItem, type MissedOffer } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { RideLine, whenLabel } from '@/src/ride-line';

type Tab = 'done' | 'missed';
const PAGE = 20;

/** My rides (Menu): past rides with their details and "Report a problem", and the rides offered but not taken. */
export default function RidesScreen() {
  const { s, api, locale } = useDriver();
  const r = s.rides;
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(params.tab === 'missed' ? 'missed' : 'done');
  const [trips, setTrips] = useState<DriverTripItem[]>();
  const [missed, setMissed] = useState<{ days: number; offers: MissedOffer[] }>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useFocusEffect(useCallback(() => {
    const fail = (e: unknown) => setError(errorText(e, locale));
    api.payments.trips({ limit: PAGE }).then((t) => { setTrips(t.trips); setMore(t.trips.length >= PAGE); }).catch(fail);
    api.missedOffers().then(setMissed).catch(fail);
  }, [api, locale]));

  async function loadMore() {
    const last = trips?.[trips.length - 1];
    if (!trips || !last) return;
    setBusy(true);
    try {
      const t = await api.payments.trips({ limit: PAGE, before: last.ended_at });
      setTrips([...trips, ...t.trips.filter((x) => !trips.some((y) => y.id === x.id))]);
      setMore(t.trips.length >= PAGE);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  const loading = !error && (tab === 'done' ? !trips : !missed);
  return (
    <Screen>
      <Segmented<Tab> value={tab} onChange={setTab} options={[{ value: 'done', label: r.tabDone }, { value: 'missed', label: r.tabMissed }]} />
      {error ? <Banner tone="danger" text={error} /> : null}
      {loading ? <ActivityIndicator /> : null}
      {tab === 'done' && trips ? (
        <Card>
          {trips.length ? null : <Text style={{ color: colors.muted }}>{r.none}</Text>}
          {trips.map((t) => <RideLine key={t.id} t={t} />)}
          {more ? <Button variant="secondary" title={s.loadMore} onPress={() => { void loadMore(); }} loading={busy} /> : null}
        </Card>
      ) : null}
      {tab === 'missed' && missed ? (
        <>
          <Text style={{ color: colors.muted }}>{r.missedHint(missed.days)}</Text>
          {missed.offers.length ? null : <Text style={{ color: colors.muted }}>{r.missedNone}</Text>}
          {missed.offers.map((o) => (
            <Card key={o.trip_id}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ fontWeight: '700', flex: 1 }}>{`${o.service_type === 'taxi' ? s.taxi : s.parcel} · ${whenLabel(o.offered_at, locale)}`}</Text>
                <Text style={{ fontWeight: '800', color: o.result === 'timeout' ? colors.danger : colors.muted }}>{o.result === 'timeout' ? r.timeout : r.declined}</Text>
              </View>
              <Row label={s.from} value={o.pickup_address ?? '—'} />
              <Row label={s.to} value={o.dropoff_address ?? '—'} />
              {o.estimate_cents != null ? <Row label={r.estimate} value={money(o.estimate_cents, locale)} /> : null}
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}
