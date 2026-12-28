import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Field, colors } from '@transpo/ui';
import { km, money, type LiveTrip, type Locale, type Strings, type TransPoClient, type TripMeterRates } from '@transpo/client';
import { blendTariff, meterShownCents, quote, tariffAt, type MeterReading, type Quote } from '@transpo/pricing';
import { parseCents } from './money-input';
import { StreetHailRouteEditor } from './street-hail';
import { relayTripMeter, setTripMeterPaused, setTripMeterPeriods, startTripMeter, watchTripMeter } from './trip-meter';

export interface TaxiMeterState {
  running: boolean;
  /** Priced reading (null until the trip's rates arrive). */
  q: Quote | null;
  /** The amount on the meter: the fare plus the mandatory per-ride fee with its tax. */
  shown: number | null;
  reading: { distance_m: number; wait_seconds: number };
  night: boolean;
  /** Waiting time as m:ss. */
  wait: string;
  /** The driver paused the meter (nothing counted until resumed). */
  paused: boolean;
  /** Pause or resume. */
  setPaused: (paused: boolean) => void;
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
  const [paused, setPausedState] = useState(false);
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
      setPausedState(m?.trip_id === trip.id ? m.paused : false);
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
  // It includes the mandatory per-ride fee from the start (Quebec: $4.10 + $1.05).
  const shown = q && rates ? meterShownCents(q, rates.tax_rules) : null;
  if (shown != null) relayTripMeter(trip.id, r, shown, paused);
  const wait = `${Math.floor(r.wait_seconds / 60)}:${String(Math.floor(r.wait_seconds % 60)).padStart(2, '0')}`;
  const setPaused = (p: boolean) => { void setTripMeterPaused(trip.id, p); };
  return { running, q, shown, reading: r, night, wait, paused, setPaused };
}

/** Full meter: big amount (readable at a glance from the driver's seat), distance, waiting time and total. */
export function MeterDisplay({ m, s, locale, big }: { m: TaxiMeterState; s: Strings; locale: Locale; big?: boolean }) {
  return (
    <View style={{ backgroundColor: colors.ink, borderRadius: 16, padding: big ? 20 : 14, alignItems: 'center', gap: 4 }}>
      <Text style={{ color: m.paused ? colors.taxi : '#CBD5E1', fontSize: big ? 18 : 15, fontWeight: m.paused ? '800' : '400' }}>
        {m.paused ? `⏸ ${s.meterPaused}` : s.meterRunning}{m.night ? ` · 🌙 ${s.nightRate}` : ''}
      </Text>
      <Text style={{ color: colors.taxi, fontSize: big ? 88 : 64, fontWeight: '800', fontVariant: ['tabular-nums'] }} adjustsFontSizeToFit numberOfLines={1}>
        {m.shown != null ? money(m.shown, locale) : '…'}
      </Text>
      <Text style={{ color: '#E2E8F0', fontSize: big ? 22 : 18, fontVariant: ['tabular-nums'] }}>{km(m.reading.distance_m, locale)} · {s.waitingTime} {m.wait}</Text>
      {m.q && m.q.total_cents !== m.shown ? <Text style={{ color: '#CBD5E1', fontSize: big ? 20 : 16 }}>{s.total}: {money(m.q.total_cents, locale)}</Text> : null}
    </View>
  );
}

/** Compact fare chip (navigation screen): only the amount. Tapping it opens the full meter. */
export function MeterChip({ m, s, locale, onPress }: { m: TaxiMeterState; s: Strings; locale: Locale; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={s.meterTapToExpand}
      style={{ backgroundColor: colors.ink, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 8, alignItems: 'center', borderWidth: 2, borderColor: colors.taxi }}>
      <Text style={{ color: colors.taxi, fontSize: 30, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{m.shown != null ? money(m.shown, locale) : '…'}</Text>
      <Text style={{ color: '#CBD5E1', fontSize: 11 }}>{s.meterTapToExpand}</Text>
    </Pressable>
  );
}

export { parseCents } from './money-input';

/**
 * "Paid in cash": the driver confirms (or corrects) the amount taken and ends the trip in one tap.
 * The card hold is released, the receipt says cash, and the driver is free for the next fare.
 */
export function CashPayment({ m, s, locale, busy, error, onConfirm }: {
  m: TaxiMeterState; s: Strings; locale: Locale; busy?: boolean; error?: string; onConfirm: (collectedCents: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const total = m.q?.total_cents ?? null;
  const cents = text ? parseCents(text) : total;
  if (!open) {
    return <Button variant="secondary" title={`💵 ${s.cashPaid}`} onPress={() => { setText(''); setOpen(true); }} disabled={busy} />;
  }
  return (
    <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 12, gap: 8 }}>
      <Text style={{ fontSize: 17, fontWeight: '800', color: colors.ink }}>💵 {s.cashPaid}</Text>
      <Field label={s.cashAmount} value={text} onChangeText={setText} keyboardType="decimal-pad"
        placeholder={total != null ? (total / 100).toFixed(2) : ''} hint={s.cashHint} />
      {text && cents == null ? <Banner tone="warn" text={s.cashAmountInvalid} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      <Button title={cents != null ? `${s.cashConfirm} · ${money(cents, locale)}` : s.cashConfirm} onPress={() => { if (cents != null) onConfirm(cents); }}
        loading={busy} disabled={cents == null} />
      <Button variant="secondary" title={s.closeLabel} onPress={() => setOpen(false)} disabled={busy} />
    </View>
  );
}

/** The meter on a taxi trip card: before "Start trip" the estimate; once running, the full panel. */
export function TaxiMeter({ trip, api, s, locale, ...panel }: Omit<MeterPanelProps, 'm'>) {
  const m = useTaxiMeter(trip, api);
  if (!m.running) {
    return (
      <View>
        <Text style={{ color: colors.muted }}>{s.estimate}: {money(trip.total_cents, locale)}</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{s.meterStartsAtPickup}</Text>
      </View>
    );
  }
  return <MeterPanel trip={trip} m={m} api={api} s={s} locale={locale} {...panel} />;
}

type Pt = { lat: number; lng: number };

/** An estimate of the meter for a trip (route + tariff + taxes from the API), as the one price riders see; null when there is none. */
export interface TripEstimate { estimate_cents: number; distance_m: number; duration_s: number }

/**
 * Estimate of the fare from `from` (through the stops) to `to`. The meter still sets the fare
 * (taxi rule): this is only to tell the passenger about how much it will cost.
 * undefined while loading, null when it can't be priced.
 */
export function useTripEstimate(api: TransPoClient, from: Pt | null | undefined, to: Pt | null | undefined, stops: Pt[] = []): TripEstimate | null | undefined {
  const key = from && to ? [from, ...stops, to].map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|') : '';
  const [v, setV] = useState<{ key: string; e: TripEstimate | null }>();
  useEffect(() => {
    if (!key || !from || !to) return;
    let gone = false;
    api.quote({ service_type: 'taxi', pickup: from, dropoff: to, stops: stops.map((x) => ({ lat: x.lat, lng: x.lng })) })
      .then((r) => {
        if (gone) return;
        const estimate_cents = r.pricing.basis === 'meter' ? r.pricing.range.low_cents : r.estimate.total_cents;
        setV({ key, e: { estimate_cents, distance_m: r.route.distance_m, duration_s: r.route.duration_s } });
      })
      .catch(() => { if (!gone) setV({ key, e: null }); });
    return () => { gone = true; };
  }, [api, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!key) return null;
  return v?.key === key ? v.e : undefined;
}

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export interface MeterPanelProps {
  trip: LiveTrip; m: TaxiMeterState; api: TransPoClient; s: Strings; locale: Locale;
  /** Dark background (full-screen meter in navigation). */
  dark?: boolean;
  onNavigate?: () => void; navigateLabel?: string; navigateIcon?: IconName;
  /** The next stop: its label and "Stop done". */
  stop?: { label: string; onDone: () => void };
  actionLabel?: string; onAction?: () => void; actionBusy?: boolean;
  onCash?: (collectedCents: number) => void; cashError?: string;
  tipHint?: string; error?: string;
}

/** One of the big square buttons under the meter (Pause, Navigate, Destination). */
function Tile({ icon, label, onPress, active, dark }: { icon: IconName; label: string; onPress: () => void; active?: boolean; dark?: boolean }) {
  const bg = active ? colors.taxi : dark ? '#1E293B' : '#F1F5F9';
  const fg = active ? colors.ink : dark ? '#fff' : colors.ink;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!active }}
      style={({ pressed }) => ({ flex: 1, minHeight: 76, borderRadius: 14, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4, opacity: pressed ? 0.8 : 1,
        borderWidth: dark && !active ? 1 : 0, borderColor: '#334155' })}>
      <Ionicons name={icon} size={28} color={fg} />
      <Text style={{ color: fg, fontSize: 15, fontWeight: '800', textAlign: 'center' }} numberOfLines={1} adjustsFontSizeToFit>{label}</Text>
    </Pressable>
  );
}

/**
 * The running taxi meter with every control in a fixed order, the same on the trip card and in
 * navigation:
 *   1. the meter (big),
 *   2. one row of big buttons: Pause/Resume, Navigate, Destination (street hail),
 *   3. the next stop, if any,
 *   4. "End of ride": the trip's main button, then "Paid in cash".
 */
export function MeterPanel({ trip, m, api, s, locale, dark, onNavigate, navigateLabel, navigateIcon, stop, actionLabel, onAction, actionBusy, onCash, cashError, tipHint, error }: MeterPanelProps) {
  const [editing, setEditing] = useState(false);
  const hail = !!trip.street_hail;
  // Street hail with a destination: the estimate for the whole ride, to tell the passenger.
  const est = useTripEstimate(api, hail && trip.dropoff_address ? trip.pickup : null, hail && trip.dropoff_address ? trip.dropoff : null, trip.stops ?? []);
  const sub = dark ? '#CBD5E1' : colors.muted;
  return (
    <View style={{ gap: 12 }}>
      <MeterDisplay m={m} s={s} locale={locale} big={dark} />
      {est ? (
        <Text style={{ color: sub, fontSize: 15, textAlign: 'center' }}>
          {s.estimateToDestination}{locale === 'fr' ? ' : ' : ': '}<Text style={{ fontWeight: '800', color: dark ? '#fff' : colors.ink }}>{money(est.estimate_cents, locale)}</Text>
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {m.running ? <Tile dark={dark} active={m.paused} icon={m.paused ? 'play' : 'pause'} label={m.paused ? s.resumeMeter : s.pauseMeter} onPress={() => m.setPaused(!m.paused)} /> : null}
        {onNavigate ? <Tile dark={dark} icon={navigateIcon ?? 'navigate'} label={navigateLabel ?? s.navigateTile} onPress={onNavigate} /> : null}
        {hail ? <Tile dark={dark} active={editing} icon="location" label={s.routeTile} onPress={() => setEditing((x) => !x)} /> : null}
      </View>
      {m.paused ? <Text style={{ color: sub, fontSize: 13 }}>{s.pauseHint}</Text> : null}
      {editing ? <StreetHailRouteEditor key={`${trip.dropoff_address}:${trip.stops?.length ?? 0}`} trip={trip} api={api} s={s} locale={locale} onClose={() => setEditing(false)} /> : null}
      {stop ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: sub }}>→ {stop.label}</Text>
          <Button variant="secondary" title={s.stopDone} onPress={stop.onDone} />
        </View>
      ) : null}
      {onAction || onCash ? (
        <View style={{ gap: 8, borderTopWidth: 1, borderColor: dark ? '#334155' : colors.line, paddingTop: 12 }}>
          <Text style={{ color: sub, fontSize: 13, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.5 }}>{s.endRideTitle}</Text>
          {error ? <Banner tone="danger" text={error} /> : null}
          {actionLabel && onAction ? <Button title={actionLabel} onPress={onAction} loading={actionBusy} /> : null}
          {onCash ? <CashPayment m={m} s={s} locale={locale} busy={actionBusy} error={cashError} onConfirm={onCash} /> : null}
          {tipHint ? <Text style={{ color: sub, fontSize: 13 }}>{tipHint}</Text> : null}
        </View>
      ) : error ? <Banner tone="danger" text={error} /> : null}
    </View>
  );
}
