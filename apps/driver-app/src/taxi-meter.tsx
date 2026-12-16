import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import { km, money, type LiveTrip, type Locale, type Strings, type TransPoClient, type TripMeterRates } from '@transpo/client';
import { blendTariff, quote, tariffAt, type MeterReading, type Quote } from '@transpo/pricing';
import { relayTripMeter, setTripMeterPeriods, startTripMeter, watchTripMeter } from './trip-meter';

export interface TaxiMeterState {
  running: boolean;
  /** Priced reading (null until the trip's rates arrive). */
  q: Quote | null;
  reading: { distance_m: number; wait_seconds: number };
  night: boolean;
  /** Waiting time as m:ss. */
  wait: string;
}

/**
 * The live meter of an active taxi trip, priced with the trip's own tariff and taxes (from the API),
 * so the driver and the rider see what will be charged. Shared by the trip card, the navigation
 * screen's fare chip and the full-screen meter.
 */
export function useTaxiMeter(trip: LiveTrip, api: TransPoClient): TaxiMeterState {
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

  const r = reading ?? { distance_m: 0, wait_seconds: 0 };
  // Rates change mid-ride when the clock crosses into another period (CTQ night rate at 23:00):
  // the base fare of the period the meter started in, each stretch at the rate in force then.
  const tz = rates?.time_zone ?? 'America/Toronto';
  const all = rates?.tariffs ?? [];
  const startedAt = rates?.started_at ? new Date(rates.started_at) : new Date();
  const start = rates ? tariffAt(all, startedAt, tz) ?? rates.tariff : undefined;
  const tariff = rates && start ? (all.length > 1 && byPeriod ? blendTariff(start, byPeriod, (id) => all.find((x) => x.id === id)) : start) : undefined;
  const night = all.length > 1 && tariffAt(all, new Date(), tz)?.period === 'night';
  const q = running && rates && tariff ? quote(tariff, rates.tax_rules, {
    service_type: 'taxi', operator_type: rates.operator_type, distance_m: r.distance_m, wait_seconds: r.wait_seconds, conditions: rates.conditions,
  }) : null;
  // The rider sees the same meter (throttled to one message every 10 s inside relayTripMeter).
  if (q) relayTripMeter(trip.id, r, q.meter_display_cents);
  const wait = `${Math.floor(r.wait_seconds / 60)}:${String(Math.floor(r.wait_seconds % 60)).padStart(2, '0')}`;
  return { running, q, reading: r, night, wait };
}

/** Full meter: big amount (readable at a glance from the driver's seat), distance, waiting time and total. */
export function MeterDisplay({ m, s, locale, big }: { m: TaxiMeterState; s: Strings; locale: Locale; big?: boolean }) {
  return (
    <View style={{ backgroundColor: colors.ink, borderRadius: 16, padding: big ? 20 : 14, alignItems: 'center', gap: 4 }}>
      <Text style={{ color: '#CBD5E1', fontSize: big ? 18 : 15 }}>{s.meterRunning}{m.night ? ` · 🌙 ${s.nightRate}` : ''}</Text>
      <Text style={{ color: colors.taxi, fontSize: big ? 88 : 64, fontWeight: '800', fontVariant: ['tabular-nums'] }} adjustsFontSizeToFit numberOfLines={1}>
        {m.q ? money(m.q.meter_display_cents, locale) : '…'}
      </Text>
      <Text style={{ color: '#E2E8F0', fontSize: big ? 22 : 18, fontVariant: ['tabular-nums'] }}>{km(m.reading.distance_m, locale)} · {s.waitingTime} {m.wait}</Text>
      {m.q ? <Text style={{ color: '#CBD5E1', fontSize: big ? 20 : 16 }}>{s.total}: {money(m.q.total_cents, locale)}</Text> : null}
    </View>
  );
}

/** Compact fare chip (navigation screen): only the amount. Tapping it opens the full meter. */
export function MeterChip({ m, s, locale, onPress }: { m: TaxiMeterState; s: Strings; locale: Locale; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={s.meterTapToExpand}
      style={{ backgroundColor: colors.ink, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 8, alignItems: 'center', borderWidth: 2, borderColor: colors.taxi }}>
      <Text style={{ color: colors.taxi, fontSize: 30, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{m.q ? money(m.q.meter_display_cents, locale) : '…'}</Text>
      <Text style={{ color: '#CBD5E1', fontSize: 11 }}>{s.meterTapToExpand}</Text>
    </Pressable>
  );
}

/** The meter on the trip card. Before "Start trip" it shows the estimate. */
export function TaxiMeter({ trip, api, s, locale }: { trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale }) {
  const m = useTaxiMeter(trip, api);
  if (!m.running) {
    return (
      <View>
        <Text style={{ color: colors.muted }}>{s.estimate}: {money(trip.total_cents, locale)}</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{s.meterStartsAtPickup}</Text>
      </View>
    );
  }
  return <MeterDisplay m={m} s={s} locale={locale} />;
}
