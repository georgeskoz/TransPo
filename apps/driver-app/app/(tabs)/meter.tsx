import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import { Banner, Button, Card, Label, Screen, colors } from '@transpo/ui';
import { ApiError, errorText, km, money } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { inClosedArea, useTaxiClosedAreas } from '@/src/closed-areas';
import { PlaceField, type Spot } from '@/src/street-hail';
import { useTripEstimate } from '@/src/taxi-meter';

/** Where the car is (fixed spot on the web preview: Gatineau); null without location permission. */
async function whereAmI(): Promise<{ lat: number; lng: number } | null> {
  if (Platform.OS === 'web') return { lat: 45.4765, lng: -75.7013 };
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== 'granted') return null;
  const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return { lat: p.coords.latitude, lng: p.coords.longitude };
}

/**
 * Street hail (a passenger who waves the taxi down and has no TransPo account). "Start the meter"
 * creates the ride on the server where the car is, already under way. Before that, the driver can
 * type where the passenger is going: the app shows the estimated fare (to tell a passenger who
 * wants to know the cost up front) and navigation starts there. The meter still sets the fare.
 * The ride: the trip card on Home then
 * runs the same meter as app rides (GPS checked by the API, pause, night rate), lets the driver add
 * the destination and stops, and at the end shows the QR code to pay by card, Apple Pay or Google
 * Pay with a tip, or records cash.
 */
export default function MeterScreen() {
  const { s, locale, driver, api, geo } = useDriver();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Places closed to taxis (TAXI_CLOSED_AREAS, today Ottawa): no street hail can start there. The API refuses too.
  const closed = useTaxiClosedAreas(api);
  const [dest, setDest] = useState<Spot | null>(null);
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  // The car's position for the estimate, once a destination is typed.
  useEffect(() => { if (dest && !here) whereAmI().then(setHere).catch(() => undefined); }, [dest, here]);
  const est = useTripEstimate(api, dest ? here : null, dest);

  if (!driver?.can_drive_taxi) {
    return <Screen><Banner tone="warn" text={`${s.taxiLocked}. ${driver?.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending}`} /></Screen>;
  }

  async function start() {
    setBusy(true); setError(undefined);
    try {
      const at = await whereAmI();
      if (!at) { setError(s.streetHailGps); return; }
      if (inClosedArea(at, closed)) { setError(`${s.hailClosedArea} ${s.inClosedArea}`); return; }
      const place = await geo.reverse(at, { locale }).catch(() => undefined);
      const trip = await api.startStreetHail({ pickup: at, pickup_address: place?.label });
      // Destination typed before starting: saved on the ride, so navigation opens straight there.
      if (dest) await api.setStreetHailRoute(trip.id, { dropoff: { lat: dest.lat, lng: dest.lng }, dropoff_address: dest.address, stops: [] }).catch(() => undefined);
      setDest(null); setHere(null);
      // The ride shows on Home (live feed), with its meter running.
      router.navigate('/');
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'driver_busy' ? s.streetHailBusy : errorText(e, locale));
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      <Card>
        <Label>{s.streetHailTitle}</Label>
        <Text style={{ fontSize: 16, color: colors.ink }}>{s.streetHailHint}</Text>
      </Card>
      <Card>
        <PlaceField label={s.hailWhereTo} value={dest} near={here ?? undefined} onPick={setDest} onRemove={dest ? () => setDest(null) : undefined} />
        {dest ? (
          // Big enough to turn the phone to the passenger.
          <View style={{ backgroundColor: colors.ink, borderRadius: 14, padding: 16, alignItems: 'center', gap: 4 }}>
            <Text style={{ color: '#CBD5E1', fontSize: 15, fontWeight: '700' }}>{s.hailEstimateTitle}</Text>
            {est === undefined ? <ActivityIndicator color="#fff" /> : est ? (
              <>
                <Text style={{ color: colors.taxi, fontSize: 40, fontWeight: '900', fontVariant: ['tabular-nums'] }} adjustsFontSizeToFit numberOfLines={1}>
                  {s.estimateRange(money(est.low_cents, locale), money(est.high_cents, locale))}
                </Text>
                <Text style={{ color: '#E2E8F0', fontSize: 16 }}>{km(est.distance_m, locale)} · {Math.max(1, Math.round(est.duration_s / 60))} {s.minutes}</Text>
              </>
            ) : <Text style={{ color: '#fff' }}>{s.estimateUnavailable}</Text>}
            <Text style={{ color: '#CBD5E1', fontSize: 13, textAlign: 'center' }}>{s.hailEstimateNote}</Text>
            <Text style={{ color: '#CBD5E1', fontSize: 13, textAlign: 'center' }}>{s.hailPayLater}</Text>
          </View>
        ) : null}
      </Card>
      {error ? <Banner tone="danger" text={error} /> : null}
      <Button title={`▶ ${s.startStreetHail}`} onPress={() => { void start(); }} loading={busy} />
    </Screen>
  );
}
