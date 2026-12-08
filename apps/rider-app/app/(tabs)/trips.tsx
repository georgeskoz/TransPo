import { Text } from 'react-native';
import { Card, Row, Screen, Title, colors } from '@transpo/ui';
import { money } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { TripReceipt } from '@/src/receipt';

export default function TripsScreen() {
  const { s, trips, locale, api } = useApp();
  return (
    <Screen>
      <Title>{s.trips}</Title>
      {trips.length === 0 ? <Text style={{ color: colors.muted }}>—</Text> : null}
      {trips.map((t) => (
        <Card key={t.id}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{(t as typeof t & { summary?: string }).summary}</Text>
          <Row label={s.status} value={s.tripStatus[t.status]} />
          <Row label={s.total} value={money(t.total_cents, locale)} />
          {t.status === 'completed' && !api.demo ? <TripReceipt tripId={t.id} /> : null}
        </Card>
      ))}
    </Screen>
  );
}
