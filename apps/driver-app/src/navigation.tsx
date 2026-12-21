import { useEffect, useRef, useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, colors } from '@transpo/ui';
import { km, type LiveTrip, type Locale, type LocationFix, type Strings, type TransPoClient } from '@transpo/client';
import { haversineM, toScreen, type LatLng, type RouteStep, type Viewport } from '@transpo/geo';
import { useDriver } from './driver-context';
import { CashPayment, MeterChip, MeterDisplay, PauseButton, useTaxiMeter } from './taxi-meter';

/** Off the planned route by more than this: ask for a new one. */
const OFF_ROUTE_M = 70;
/** Close enough to a manoeuvre point to count it as done. */
const STEP_DONE_M = 30;
/** Arriving: the meter chip and the main button come forward. */
const ARRIVING_M = 150;
const ZOOM = 16;

type IconName = React.ComponentProps<typeof Ionicons>['name'];
const ICON: Record<string, IconName> = {
  turn_left: 'arrow-back', sharp_left: 'arrow-back', slight_left: 'arrow-up', turn_right: 'arrow-forward', sharp_right: 'arrow-forward',
  slight_right: 'arrow-up', straight: 'arrow-up', depart: 'navigate', uturn: 'return-down-back', roundabout: 'refresh-circle',
  merge: 'git-merge', ramp: 'trending-up', arrive: 'flag', ferry: 'boat',
};
const ROTATE: Record<string, string> = { slight_left: '-35deg', slight_right: '35deg' };

/** Distance from a point to the nearest point of a path (metres, approximate). */
function offRouteM(p: LatLng, path: LatLng[]): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    // Project on the segment in a local flat frame.
    const kx = Math.cos((p.lat * Math.PI) / 180) * 111_320, ky = 110_540;
    const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky, bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export function Segment({ a, b, color, width }: { a: { x: number; y: number }; b: { x: number; y: number }; color: string; width: number }) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 0.5) return null;
  return (
    <View pointerEvents="none" style={{
      position: 'absolute', left: (a.x + b.x) / 2 - len / 2, top: (a.y + b.y) / 2 - width / 2, width: len, height: width,
      backgroundColor: color, borderRadius: width / 2, transform: [{ rotate: `${Math.atan2(b.y - a.y, b.x - a.x)}rad` }],
    }} />
  );
}

/**
 * Stops on a taxi ride: how many the driver has done (tapped "Stop done, continue"), per trip.
 * Kept in memory for the app session so closing and reopening the map keeps the progress.
 */
const stopsDone = new Map<string, number>();
const stopListeners = new Set<() => void>();

/** The trip's next stop (index into trip.stops) or null when every stop is done; and "mark done". */
export function useNextStop(trip: LiveTrip): { index: number | null; done: () => void } {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    stopListeners.add(f);
    return () => { stopListeners.delete(f); };
  }, []);
  const n = trip.stops?.length ?? 0;
  const k = stopsDone.get(trip.id) ?? 0;
  return {
    index: k < n ? k : null,
    done: () => { stopsDone.set(trip.id, Math.min(n, k + 1)); stopListeners.forEach((f) => f()); },
  };
}

/** True for a minute after the rider changes the destination (the drop-off moved while this screen was open). */
export function useDestinationChanged(trip: LiveTrip): boolean {
  const key = `${trip.dropoff.lat},${trip.dropoff.lng}`;
  const first = useRef(key);
  const [changedAt, setChangedAt] = useState<number>();
  useEffect(() => {
    if (key === first.current) return;
    first.current = key;
    setChangedAt(Date.now());
    const t = setTimeout(() => setChangedAt(undefined), 60_000);
    return () => clearTimeout(t);
  }, [key]);
  return changedAt != null;
}

/**
 * Turn-by-turn navigation inside the driver app (no switching to another maps app): the next
 * manoeuvre in big letters with its distance, the map following the car with the route drawn,
 * the time and distance left. Re-routes when the driver leaves the route. On a running taxi ride
 * the meter shrinks to a fare chip; tapping it opens the full meter with the trip's main action.
 */
export function NavigationView({ trip, position, api, s, locale, actionLabel, onAction, actionBusy, onCash, cashError, onClose }: {
  trip: LiveTrip; position: LocationFix | undefined; api: TransPoClient; s: Strings; locale: Locale;
  /** The trip's next step (Arrived, Start trip, Complete trip...), shown when arriving and in the full meter. */
  actionLabel?: string; onAction?: () => void; actionBusy?: boolean;
  /** Taxi at the destination: "Paid in cash" in the full meter ends the trip with the amount taken. */
  onCash?: (collectedCents: number) => void; cashError?: string;
  onClose: () => void;
}) {
  const { geo } = useDriver();
  const toPickup = trip.status === 'matched' || trip.status === 'arrived';
  // After pickup: each stop in turn (the driver taps "Stop done"), then the destination.
  const nextStop = useNextStop(trip);
  const destChanged = useDestinationChanged(trip);
  const stopIdx = toPickup ? null : nextStop.index;
  const stop = stopIdx != null ? trip.stops![stopIdx]! : null;
  const target = toPickup ? trip.pickup : stop ?? trip.dropoff;
  const [route, setRoute] = useState<{ path: LatLng[]; steps: RouteStep[]; distance_m: number; duration_s: number }>();
  const [rerouting, setRerouting] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [meterOpen, setMeterOpen] = useState(false);
  const lastFetch = useRef(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const held = useRef<Viewport | undefined>(undefined);
  const meter = useTaxiMeter(trip, api);
  const taxiRunning = trip.service_type === 'taxi' && trip.status === 'in_progress';

  // Route from where the car is to the pickup (or the destination), again when off the route.
  const here = position ? { lat: position.lat, lng: position.lng } : undefined;
  const off = here && route ? offRouteM(here, route.path) : 0;
  const needRoute = !!here && (!route || off > OFF_ROUTE_M);
  useEffect(() => { setRoute(undefined); setStepIdx(0); lastFetch.current = 0; }, [target.lat, target.lng]);
  useEffect(() => {
    if (!needRoute || !here) return;
    if (Date.now() - lastFetch.current < 15_000) return; // at most one new route every 15 s
    lastFetch.current = Date.now();
    let gone = false;
    setRerouting(!!route);
    geo.route(here, target, { steps: true, locale }).then((r) => {
      if (gone) return;
      setRoute({ path: r.path, steps: r.steps ?? [], distance_m: r.distance_m, duration_s: r.duration_s });
      setStepIdx(0);
    }).catch(() => undefined).finally(() => { if (!gone) setRerouting(false); });
    return () => { gone = true; };
  }, [needRoute, here?.lat, here?.lng, target.lat, target.lng, geo, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  // Move to the next manoeuvre once the car reaches it.
  const steps = route?.steps ?? [];
  useEffect(() => {
    if (!here || !steps.length) return;
    let i = stepIdx;
    while (i + 1 < steps.length && haversineM(here, steps[i + 1]!.start) < STEP_DONE_M) i++;
    if (i !== stepIdx) setStepIdx(i);
  }, [here?.lat, here?.lng, steps, stepIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = steps[stepIdx + 1] ?? steps[stepIdx];
  const toNext = here && next ? haversineM(here, next.start) : null;
  const left = here ? haversineM(here, target) : null;
  // Distance left along the route: what remains of this step plus the steps after it.
  const leftOnRoute = here && steps.length ? (toNext ?? 0) + steps.slice(stepIdx + 1).reduce((n, x) => n + x.distance_m, 0) : route?.distance_m ?? left;
  const minutesLeft = route && route.distance_m > 0 && leftOnRoute != null ? Math.max(1, Math.round((route.duration_s * (leftOnRoute / route.distance_m)) / 60)) : null;
  const arriving = left != null && left < ARRIVING_M;

  // Map: centred on the car; a new image only when the car nears the edge (each image is a paid request).
  let v: Viewport | undefined;
  if (size.w > 0) {
    const centre = here ?? target;
    const fresh: Viewport = { center: centre, zoom: ZOOM, width: size.w, height: size.h };
    const h = held.current;
    const edge = (p: LatLng, vp: Viewport) => { const q = toScreen(vp, p); return q.x < vp.width * 0.2 || q.x > vp.width * 0.8 || q.y < vp.height * 0.2 || q.y > vp.height * 0.8; };
    held.current = !h || h.width !== size.w || h.height !== size.h || edge(centre, h) ? fresh : h;
    v = held.current;
  }
  const url = v ? geo.mapImageUrl({ center: v.center, zoom: v.zoom, width: v.width, height: v.height }) : undefined;
  const pts = v && route ? route.path.map((p) => toScreen(v!, p)) : [];
  const car = v && here ? toScreen(v, here) : null;
  const pin = v ? toScreen(v, target) : null;

  if (meterOpen && taxiRunning) {
    // Full meter, all options: amount, distance, waiting time, total, and the trip's next step.
    return (
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.ink }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, padding: 16, gap: 16, justifyContent: 'center' }}>
        <MeterDisplay m={meter} s={s} locale={locale} big />
        <PauseButton m={meter} s={s} />
        {actionLabel && onAction ? <Button title={actionLabel} onPress={onAction} loading={actionBusy} /> : null}
        {onCash ? <CashPayment m={meter} s={s} locale={locale} busy={actionBusy} error={cashError} onConfirm={onCash} /> : null}
        <Button variant="secondary" title={s.meterMinimize} onPress={() => setMeterOpen(false)} />
      </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  const icon = next ? ICON[next.maneuver] ?? 'arrow-up' : 'navigate';
  const heading = toPickup ? s.navToPickup : stopIdx != null ? s.navToStop(stopIdx + 1) : s.navToDropoff;
  return (
    <View style={{ flex: 1, backgroundColor: '#E8EEF3' }}>
      {/* Next manoeuvre */}
      <View style={{ backgroundColor: colors.brand, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Ionicons name={arriving ? 'flag' : icon} size={48} color="#fff" style={next && ROTATE[next.maneuver] ? { transform: [{ rotate: ROTATE[next.maneuver]! }] } : undefined} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#fff', fontSize: 30, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
            {arriving ? (stopIdx != null ? s.arrivingStop(stopIdx + 1) : s.arrivingDestination) : toNext != null ? km(Math.round(toNext / 10) * 10, locale) : '…'}
          </Text>
          <Text style={{ color: '#DBEAFE', fontSize: 18, fontWeight: '600' }} numberOfLines={2}>
            {rerouting ? s.rerouting : arriving ? (toPickup ? trip.pickup_address : stop ? stop.address : trip.dropoff_address) ?? '' : next?.instruction ?? heading}
          </Text>
        </View>
      </View>
      {destChanged ? (
        <View style={{ backgroundColor: colors.taxi, paddingHorizontal: 16, paddingVertical: 8 }}>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{s.destinationChanged}: {trip.dropoff_address ?? ''}</Text>
        </View>
      ) : null}
      {steps[stepIdx + 2] && !arriving ? (
        <View style={{ backgroundColor: '#172554', paddingHorizontal: 16, paddingVertical: 6 }}>
          <Text style={{ color: '#BFDBFE' }} numberOfLines={1}>{s.navThen}: {steps[stepIdx + 2]!.instruction}</Text>
        </View>
      ) : null}

      {/* Map following the car */}
      <View style={{ flex: 1, overflow: 'hidden' }} onLayout={(e) => setSize({ w: Math.min(1280, Math.round(e.nativeEvent.layout.width)), h: Math.min(1280, Math.round(e.nativeEvent.layout.height)) })}>
        {url && v ? <Image source={{ uri: url }} style={{ position: 'absolute', width: v.width, height: v.height }} /> : null}
        {pts.slice(1).map((b, i) => <Segment key={i} a={pts[i]!} b={b} color={colors.brand} width={6} />)}
        {pin ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: pin.x - 14, top: pin.y - 14, width: 28, height: 28, borderRadius: 14, backgroundColor: toPickup ? colors.brand : colors.parcel, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>{toPickup ? 'A' : stopIdx != null ? stopIdx + 1 : 'B'}</Text>
          </View>
        ) : null}
        {car ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: car.x - 18, top: car.y - 18, width: 36, height: 36, borderRadius: 18, backgroundColor: colors.ink, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', transform: [{ rotate: `${position?.heading ?? 0}deg` }] }}>
            <Ionicons name="navigate" size={18} color="#fff" style={{ transform: [{ rotate: '-45deg' }] }} />
          </View>
        ) : null}
        {/* Fare chip: the amount only; tap for the full meter. */}
        {taxiRunning ? <View style={{ position: 'absolute', left: 12, bottom: 12 }}><MeterChip m={meter} s={s} locale={locale} onPress={() => setMeterOpen(true)} /></View> : null}
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={s.closeNavigation}
          style={{ position: 'absolute', right: 12, top: 12, width: 44, height: 44, borderRadius: 22, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line }}>
          <Ionicons name="close" size={24} color={colors.ink} />
        </Pressable>
        {geo.attribution ? <Text style={{ position: 'absolute', right: 6, bottom: 4, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
      </View>

      {/* Time and distance left, and the trip's next step when arriving */}
      <View style={{ backgroundColor: '#fff', padding: 12, gap: 8, borderTopWidth: 1, borderColor: colors.line }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontSize: 22, fontWeight: '800' }}>{minutesLeft != null ? `${minutesLeft} ${s.minutes}` : '…'}</Text>
          <Text style={{ fontSize: 18, color: colors.muted }}>{leftOnRoute != null ? km(leftOnRoute, locale) : ''}</Text>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.brand }}>{heading}</Text>
        </View>
        {/* At a stop: "Stop done" sends the navigation on to the next stop or the destination (the meter keeps running). */}
        {stopIdx != null ? <Button title={s.stopDone} variant={arriving ? 'primary' : 'secondary'} onPress={nextStop.done} /> : null}
        {arriving && stopIdx == null && actionLabel && onAction ? <Button title={actionLabel} onPress={onAction} loading={actionBusy} /> : null}
      </View>
    </View>
  );
}
