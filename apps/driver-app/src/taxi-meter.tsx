import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import { km, money, type LiveTrip, type Locale, type Strings, type TransPoClient, type TripMeterRates } from '@transpo/client';
import { blendTariff, quote, tariffAt, type MeterReading } from '@transpo/pricing';
import { relayTripMeter, setTripMeterPeriods, startTripMeter, watchTripMeter } from './trip-meter';

/**
 * The live meter on an active taxi trip, priced with the trip's own tariff and taxes (from the
 * API), so the driver and the rider see what will be charged. Before "Start trip" it shows the estimate.
 */
export function TaxiMeter({ trip, api, s, locale }: { trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale }) {
  const [rates, setRates] = useState<TripMeterRates>();
  const [reading, setReading] = useState<{ distance_m: number; wait_seconds: number } | null>(null);
  const [byPeriod, setByPeriod] = useState<Record<string, MeterReading>>();
  const running = trip.status === 'in_progress';

  useEffect(() => {
    if (!running) return;
    let gone = false;
    api.tripMeter(trip.id).then((r) => {
      if (gone) return;
      setRates(r);
      if (r.tariffs && r.time_zone) setTripMeterPeriods(trip.id, r.tariffs, r.time_zone, r.tariff);
      // App reinstalled or another phone: carry on from when the trip started (the API also has the GPS trail).
      void startTripMeter(trip.id, r.started_at ? Date.parse(r.started_at) : Date.now());
    }).catch(() => undefined);
    const stop = watchTripMeter((m) => {
      setReading(m?.trip_id === trip.id ? m.meter : null);
      setByPeriod(m?.trip_id === trip.id ? m.by_period : undefined);
    });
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
  // Rates change mid-ride when the clock crosses into another period (CTQ night rate at 23:00):
  // the base fare of the period the meter started in, each stretch at the rate in force then.
  const tz = rates?.time_zone ?? 'America/Toronto';
  const all = rates?.tariffs ?? [];
  const startedAt = rates?.started_at ? new Date(rates.started_at) : new Date();
  const start = rates ? tariffAt(all, startedAt, tz) ?? rates.tariff : undefined;
  const tariff = rates && start ? (all.length > 1 && byPeriod ? blendTariff(start, byPeriod, (id) => all.find((x) => x.id === id)) : start) : undefined;
  const night = all.length > 1 && tariffAt(all, new Date(), tz)?.period === 'night';
  const q = rates && tariff ? quote(tariff, rates.tax_rules, {
    service_type: 'taxi', operator_type: rates.operator_type, distance_m: r.distance_m, wait_seconds: r.wait_seconds, conditions: rates.conditions,
  }) : null;
  // The rider sees the same meter (throttled to one message every 10 s inside relayTripMeter).
  if (q) relayTripMeter(trip.id, r, q.meter_display_cents);
  const wait = `${Math.floor(r.wait_seconds / 60)}:${String(Math.floor(r.wait_seconds % 60)).padStart(2, '0')}`;
  return (
    <View style={{ backgroundColor: colors.ink, borderRadius: 12, padding: 12, alignItems: 'center' }}>
      <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{s.meterRunning}{night ? ` · 🌙 ${s.nightRate}` : ''}</Text>
      <Text style={{ color: colors.taxi, fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
        {q ? money(q.meter_display_cents, locale) : '…'}
      </Text>
      <Text style={{ color: '#CBD5E1' }}>{km(r.distance_m, locale)} · {s.waitingTime} {wait}</Text>
      {q ? <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{s.total}: {money(q.total_cents, locale)}</Text> : null}
    </View>
  );
}
