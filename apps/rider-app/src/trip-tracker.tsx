import { useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Button, Card, colors } from '@transpo/ui';
import { useApp } from './app-context';

const CANCELLABLE = ['requested', 'matched', 'arrived'];

/** Live status of one trip: searching, driver on the way (with ETA), arrived, aboard, done. */
export function TripTracker({ id }: { id: string }) {
  const { s, api, live, liveConnected, trips, cancelTrip } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const trip = live[id];
  const status = trip?.status ?? trips.find((x) => x.id === id)?.status ?? 'requested';
  const tone = status === 'unfulfilled' || status === 'cancelled' ? colors.danger : status === 'completed' ? colors.parcel : colors.brand;

  async function cancel() {
    setBusy(true); setError(undefined);
    try { await cancelTrip(id); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Card style={{ borderColor: tone, borderWidth: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: tone }} />
        <Text style={{ fontSize: 18, fontWeight: '800' }}>{s.tripStatus[status]}</Text>
      </View>
      {status === 'matched' && trip?.eta_sec != null ? (
        <Text style={{ fontSize: 16 }}>{s.etaMinutes} {Math.max(1, Math.round(trip.eta_sec / 60))} {s.minutes}</Text>
      ) : null}
      {trip?.driver_location && (status === 'matched' || status === 'arrived') ? (
        <Text style={{ color: colors.muted }}>📍 {trip.driver_location.lat.toFixed(4)}, {trip.driver_location.lng.toFixed(4)}</Text>
      ) : null}
      {!api.demo && !liveConnected ? <Banner tone="warn" text={s.liveOffline} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      {CANCELLABLE.includes(status) ? <Button variant="secondary" title={s.cancelTrip} onPress={cancel} loading={busy} /> : null}
    </Card>
  );
}
