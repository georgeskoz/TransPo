import { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { Banner, Button, Card, Divider, Label, Row, Screen, Segmented, colors } from '@transpo/ui';
import { km, lineLabel, money } from '@transpo/client';
import { mergeTaxRules, presets, quote, selectTariff } from '@transpo/pricing';
import { useDriver } from '@/src/driver-context';
import { inClosedArea, ottawaClosed, useTaxiClosedAreas } from '@/src/closed-areas';

const WAIT_SPEED_KMH = 15; // below this speed the meter counts waiting time

function haversineM(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const R = 6_371_000, r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.latitude - a.latitude) / 2) ** 2 + Math.cos(r(a.latitude)) * Math.cos(r(b.latitude)) * Math.sin(r(b.longitude - a.longitude) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Stand-alone meter for a street hail (not booked in the app). Distance comes from GPS;
 * time below 15 km/h counts as waiting. App trips use the meter on the trip card instead
 * (src/taxi-meter.tsx), which is priced with the trip's tariff and sent to the API at drop-off.
 */
export default function MeterScreen() {
  const { s, locale, driver, api } = useDriver();
  const [region, setRegion] = useState<'QC' | 'ON'>('QC');
  const [running, setRunning] = useState(false);
  // Ottawa closed to taxis (TAXI_CLOSED_AREAS): no Ottawa tariff, and the meter won't start in Ottawa.
  const closed = useTaxiClosedAreas(api);
  const onClosed = ottawaClosed(closed);
  useEffect(() => { if (onClosed && !running) setRegion('QC'); }, [onClosed, running]);
  const [distanceM, setDistanceM] = useState(0);
  const [waitS, setWaitS] = useState(0);
  const [error, setError] = useState<string>();
  const sub = useRef<Location.LocationSubscription | null>(null);
  const last = useRef<{ coords: { latitude: number; longitude: number }; timestamp: number } | null>(null);

  useEffect(() => () => sub.current?.remove(), []);

  if (!driver?.can_drive_taxi) {
    return <Screen><Banner tone="warn" text={`${s.taxiLocked}. ${driver?.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending}`} /></Screen>;
  }

  const p = presets;
  const chain = region === 'QC' ? [[p.CTQ_DAY, p.CTQ_NIGHT]] : [[p.OTTAWA_TAXI]];
  const tariff = selectTariff(chain, 'taxi', new Date(), 'America/Toronto');
  const q = quote(tariff, mergeTaxRules(region === 'QC' ? [p.QC_TAX] : [p.ON_TAX]), {
    service_type: 'taxi', operator_type: 'taxi', distance_m: distanceM, wait_seconds: waitS,
  });

  async function start() {
    setError(undefined); setDistanceM(0); setWaitS(0); last.current = null;
    if (onClosed && region === 'ON') { setError(s.ottawaClosed); return; }
    if (Platform.OS === 'web') { setRunning(true); return; } // web preview uses the simulate buttons
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') { setError('GPS'); return; }
    if (closed.length > 0) {
      // A street hail can't start inside a closed area (pickup side decides).
      const here = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null);
      if (here && inClosedArea({ lat: here.coords.latitude, lng: here.coords.longitude }, closed)) { setError(s.inClosedArea); return; }
    }
    setRunning(true);
    sub.current = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 0 },
      (loc) => {
        const prev = last.current;
        last.current = loc;
        if (!prev) return;
        const dt = (loc.timestamp - prev.timestamp) / 1000;
        if (dt <= 0) return;
        const d = haversineM(prev.coords, loc.coords);
        const kmh = (d / dt) * 3.6;
        if (loc.coords.accuracy != null && loc.coords.accuracy > 50) return; // ignore poor fixes
        if (kmh < WAIT_SPEED_KMH) setWaitS((w) => w + dt);
        else setDistanceM((x) => x + d);
      },
    );
  }

  function stop() {
    sub.current?.remove();
    sub.current = null;
    setRunning(false);
  }

  return (
    <Screen>
      <Card>
        <Label>{s.meterTitle}</Label>
        <Segmented value={region} onChange={(v) => !running && setRegion(v)}
          options={onClosed ? [{ value: 'QC', label: 'Gatineau (QC)' }] : [{ value: 'QC', label: 'Gatineau (QC)' }, { value: 'ON', label: 'Ottawa (ON)' }]} />
        {onClosed ? <Banner tone="info" text={s.ottawaClosed} /> : null}
      </Card>

      <Card style={{ alignItems: 'center', backgroundColor: colors.ink }}>
        <Text style={{ color: colors.taxi, fontSize: 56, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
          {money(q.meter_display_cents, locale)}
        </Text>
        <Text style={{ color: '#CBD5E1' }}>
          {tariff.period === 'night' ? '🌙' : '☀️'} {km(distanceM, locale)} · {s.waiting} {Math.floor(waitS / 60)}:{String(Math.floor(waitS % 60)).padStart(2, '0')}
        </Text>
      </Card>

      <Card>
        <Row label={s.fare} value={money(q.fare_cents, locale)} />
        {q.fees.map((f) => <Row key={f.code} label={lineLabel(f.code, f.label, locale)} value={money(f.amount_cents, locale)} />)}
        {q.taxes.map((x) => <Row key={x.code} label={lineLabel(x.code, x.label, locale)} value={money(x.amount_cents, locale)} />)}
        <Divider />
        <Row strong label={s.total} value={money(q.total_cents, locale)} />
      </Card>

      {error ? <Banner tone="danger" text={error} /> : null}

      {running ? <Button variant="danger" title={s.stop} onPress={stop} /> : <Button title={s.start} onPress={start} />}
      {running && Platform.OS === 'web' ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Button variant="secondary" title="+1 km" onPress={() => setDistanceM((x) => x + 1000)} /></View>
          <View style={{ flex: 1 }}><Button variant="secondary" title={`+1 min ${s.waiting}`} onPress={() => setWaitS((x) => x + 60)} /></View>
        </View>
      ) : null}
    </Screen>
  );
}
