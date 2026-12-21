import { useState } from 'react';
import { Platform, Text } from 'react-native';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import { Banner, Button, Card, Label, Screen, colors } from '@transpo/ui';
import { ApiError, errorText } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { inClosedArea, useTaxiClosedAreas } from '@/src/closed-areas';

/**
 * Street hail (a passenger who waves the taxi down and has no TransPo account). "Start the meter"
 * creates the ride on the server where the car is, already under way: the trip card on Home then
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

  if (!driver?.can_drive_taxi) {
    return <Screen><Banner tone="warn" text={`${s.taxiLocked}. ${driver?.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending}`} /></Screen>;
  }

  async function start() {
    setBusy(true); setError(undefined);
    try {
      let at: { lat: number; lng: number };
      if (Platform.OS === 'web') at = { lat: 45.4765, lng: -75.7013 }; // web preview: Gatineau
      else {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== 'granted') { setError(s.streetHailGps); return; }
        const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        at = { lat: p.coords.latitude, lng: p.coords.longitude };
      }
      if (inClosedArea(at, closed)) { setError(s.inClosedArea); return; }
      const place = await geo.reverse(at, { locale }).catch(() => undefined);
      await api.startStreetHail({ pickup: at, pickup_address: place?.label });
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
      {error ? <Banner tone="danger" text={error} /> : null}
      <Button title={`▶ ${s.startStreetHail}`} onPress={() => { void start(); }} loading={busy} />
    </Screen>
  );
}
