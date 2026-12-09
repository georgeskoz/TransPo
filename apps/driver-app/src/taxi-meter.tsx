import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import { km, money, type LiveTrip, type Locale, type Strings, type TransPoClient, type TripMeterRates } from '@transpo/client';
import { quote } from '@transpo/pricing';
import { startTripMeter, watchTripMeter } from './trip-meter';

/**
 * The live meter on an active taxi trip, priced with the trip's own tariff and taxes (from the
 * API), so the driver and the rider see what will be charged. Before "Start trip" it shows the estimate.
 */
export function TaxiMeter({ trip, api, s, locale }: { trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale }) {
  const [rates, setRates] = useState<TripMeterRates>();
  const [reading, setReading] = useState<{ distance_m: number; wait_seconds: number } | null>(null);
  const running = trip.status === 'in_progress';

  useEffect(() => {
    if (!running) return;
    let gone = false;
    api.tripMeter(trip.id).then((r) => {
      if (gone) return;
      setRates(r);
      // App reinstalled or another phone: carry on from when the trip started (the API also has the GPS trail).
      void startTripMeter(trip.id, r.started_at ? Date.parse(r.started_at) : Date.now());
    }).catch(() => undefined);
    const stop = watchTripMeter((m) => setReading(m?.trip_id === trip.id ? m.meter : null));
    return () => { gone = true; stop(); };
  }, [api, trip.id, running]);

  if (!running) {
    return (
      <View>
        <Text style={{ color: colors.muted }}>{s.estimate}: {money(trip.total_cents, locale)}</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{s.meterStartsAtPickup}</Text>
      </View>
    );
  }

  const r = reading ?? { distance_m: 0, wait_seconds: 0 };
  const q = rates ? quote(rates.tariff, rates.tax_rules, {
    service_type: 'taxi', operator_type: rates.operator_type, distance_m: r.distance_m, wait_seconds: r.wait_seconds, conditions: rates.conditions,
  }) : null;
  const wait = `${Math.floor(r.wait_seconds / 60)}:${String(Math.floor(r.wait_seconds % 60)).padStart(2, '0')}`;
  return (
    <View style={{ backgroundColor: colors.ink, borderRadius: 12, padding: 12, alignItems: 'center' }}>
      <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{s.meterRunning}</Text>
      <Text style={{ color: colors.taxi, fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
        {q ? money(q.meter_display_cents, locale) : '…'}
      </Text>
      <Text style={{ color: '#CBD5E1' }}>{km(r.distance_m, locale)} · {s.waitingTime} {wait}</Text>
      {q ? <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{s.total}: {money(q.total_cents, locale)}</Text> : null}
    </View>
  );
}
