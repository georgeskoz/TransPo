import { Text } from 'react-native';
import { Card, Row, Screen, Title, colors } from '@transpo/ui';
import { isActive, money, onRiderScreen } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { taxiEstimate } from '@/src/components';
import { RideHistory } from '@/src/ride-history';
import { TripTracker } from '@/src/trip-tracker';

export default function TripsScreen() {
  const { s, trips, locale, live, api, dismissed } = useApp();
  // Trips in progress come from the live feed, so they show up after reopening the app
  // (e.g. from a "driver on the way" notification).
  // Also trips that just ended and still wait for the rider (tip, rating), or that the driver cancelled.
  const current = Object.values(live).filter((t) => isActive(t) || (onRiderScreen(t) && !dismissed.includes(t.id)));
  return (
    <Screen>
      <Title>{s.trips}</Title>
      {current.map((t) => <TripTracker key={t.id} id={t.id} />)}
      {/* Past rides come from the server; the demo only has this session's. */}
      {api.demo ? null : <RideHistory hide={current.map((t) => t.id)} />}
      {api.demo && trips.length === 0 ? <Text style={{ color: colors.muted }}>—</Text> : null}
      {(api.demo ? trips : []).map((t) => (
        <Card key={t.id}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{(t as typeof t & { summary?: string }).summary}</Text>
          <Row label={s.status} value={s.tripStatus[t.status]} />
          <Row label={t.service_type === 'taxi' ? s.estimate : s.total} value={t.service_type === 'taxi' ? taxiEstimate(t.total_cents, locale) : money(t.total_cents, locale)} />
        </Card>
      ))}
    </Screen>
  );
}
