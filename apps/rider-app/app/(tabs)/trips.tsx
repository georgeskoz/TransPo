import { Text } from 'react-native';
import { Card, Row, Screen, Title, colors } from '@transpo/ui';
import { isActive, money } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { TripReceipt } from '@/src/receipt';
import { TripTracker } from '@/src/trip-tracker';

export default function TripsScreen() {
  const { s, trips, locale, live, api } = useApp();
  // Trips in progress come from the live feed, so they show up after reopening the app
  // (e.g. from a "driver on the way" notification).
  const current = Object.values(live).filter(isActive);
  return (
    <Screen>
      <Title>{s.trips}</Title>
      {current.map((t) => <TripTracker key={t.id} id={t.id} />)}
      {trips.length === 0 ? <Text style={{ color: colors.muted }}>—</Text> : null}
      {trips.map((t) => (
        <Card key={t.id}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{(t as typeof t & { summary?: string }).summary}</Text>
          <Row label={s.status} value={s.tripStatus[t.status]} />
          <Row label={t.service_type === 'taxi' ? s.estimate : s.total} value={money(t.total_cents, locale)} />
          {t.status === 'completed' && !api.demo ? <TripReceipt tripId={t.id} /> : null}
        </Card>
      ))}
    </Screen>
  );
}
