import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import * as Speech from 'expo-speech';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Button, KeyboardScroll, colors } from '@transpo/ui';
import { km, type LiveTrip, type Locale, type LocationFix, type Strings, type TransPoClient } from '@transpo/client';
import { haversineM, toScreen, type LatLng, type RouteStep, type Viewport } from '@transpo/geo';
import { useDriver } from './driver-context';
import { saveSettings, useDeviceSettings, useNightMap } from './device-settings';
import { SafetyButton } from './safety';
import { MeterChip, MeterPanel, useTaxiMeter } from './taxi-meter';

/** Off the planned route by more than this: ask for a new one. */
const OFF_ROUTE_M = 70;
/** Close enough to a manoeuvre point to count it as done. */
const STEP_DONE_M = 30;
/** Arriving: the meter chip and the main button come forward. */
const ARRIVING_M = 150;
const ZOOM = 16;
/** Spoken again ("In 200 m, turn left") when the car gets this close to the manoeuvre. */
const SAY_NEAR_M = 200;

/** Spoken directions: each new manoeuvre once ahead, again when close, and the arrival. */
function useVoice(on: boolean, locale: Locale) {
  const said = useRef(new Set<string>());
  useEffect(() => { if (!on) void Speech.stop(); }, [on]);
  useEffect(() => () => { void Speech.stop(); }, []);
  return (key: string, text: string | undefined) => {
    if (!on || !text || said.current.has(key)) return;
    said.current.add(key);
    void Speech.stop();
    Speech.speak(text, { language: locale === 'fr' ? 'fr-CA' : 'en-CA', rate: 1 });
  };
}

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

/** Where the driver is heading now: the pickup, then each stop not done yet, then the destination. */
export function headingTo(trip: LiveTrip): LatLng {
  if (trip.status === 'matched' || trip.status === 'arrived') return trip.pickup;
  return trip.stops?.[stopsDone.get(trip.id) ?? 0] ?? trip.dropoff;
}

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

export interface RouteChange { kind: 'stop' | 'destination'; address: string | null }

/**
 * What the rider just changed, for a minute: a stop added on the way, or a new destination. Two
 * different messages for the driver. Not on street hails, where the driver sets the route.
 */
export function useRouteChange(trip: LiveTrip): RouteChange | undefined {
  const dest = `${trip.dropoff.lat},${trip.dropoff.lng}`;
  const count = trip.stops?.length ?? 0;
  const seen = useRef({ dest, count });
  const [change, setChange] = useState<RouteChange>();
  useEffect(() => {
    const before = seen.current;
    if (dest === before.dest && count === before.count) return;
    seen.current = { dest, count };
    if (trip.street_hail) return;
    if (dest !== before.dest) setChange({ kind: 'destination', address: trip.dropoff_address });
    else if (count > before.count) setChange({ kind: 'stop', address: trip.stops![count - 1]!.address });
  }, [dest, count, trip]);
  useEffect(() => {
    if (!change) return;
    const t = setTimeout(() => setChange(undefined), 60_000);
    return () => clearTimeout(t);
  }, [change]);
  return change;
}

export const routeChangeText = (c: RouteChange, s: Strings) =>
  [c.kind === 'stop' ? s.stopAdded : s.destinationChanged, c.address].filter(Boolean).join(' · ');

/** One big figure of the bottom bar (arrival time, minutes, distance) with its small label under it. */
function NavStat({ value, label, color = colors.ink }: { value: string; label: string; color?: string }) {
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, alignItems: 'center' }} accessible accessibilityLabel={`${label} ${value}`}>
      <Text style={{ fontSize: 28, fontWeight: '900', color, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={{ fontSize: 13, color: colors.muted }} numberOfLines={1}>{label}</Text>
    </View>
  );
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
  const night = useNightMap();
  const toPickup = trip.status === 'matched' || trip.status === 'arrived';
  // After pickup: each stop in turn (the driver taps "Stop done"), then the destination.
  const nextStop = useNextStop(trip);
  const routeChange = useRouteChange(trip);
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

  // Voice: the next manoeuvre as soon as it is known, again when close, then the arrival.
  const { voice } = useDeviceSettings();
  const say = useVoice(voice, locale);
  const tk = `${target.lat},${target.lng}`;
  useEffect(() => {
    if (arriving) { say(`${tk}:arrive`, stopIdx != null ? s.arrivingStop(stopIdx + 1) : toPickup ? s.navArrived : s.arrivingDestination); return; }
    if (!next || rerouting) return;
    if (toNext != null && toNext < SAY_NEAR_M) say(`${tk}:${stepIdx}:near`, `${locale === 'fr' ? 'Dans' : 'In'} ${km(Math.round(toNext / 10) * 10, locale)}, ${next.instruction}`);
    else say(`${tk}:${stepIdx}:ahead`, next.instruction);
  }, [arriving, stepIdx, next?.instruction, toNext != null && toNext < SAY_NEAR_M, rerouting, tk]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const url = v ? geo.mapImageUrl({ center: v.center, zoom: v.zoom, width: v.width, height: v.height, night }) : undefined;
  const pts = v && route ? route.path.map((p) => toScreen(v!, p)) : [];
  const car = v && here ? toScreen(v, here) : null;
  const pin = v ? toScreen(v, target) : null;

  if (meterOpen && taxiRunning) {
    // Full meter: the same panel as the trip card (meter, Pause / back to the map / Destination, end of ride).
    return (
      <KeyboardScroll style={{ flex: 1, backgroundColor: colors.ink }} contentContainerStyle={{ flexGrow: 1, padding: 16, justifyContent: 'center' }}>
        <MeterPanel dark trip={trip} m={meter} api={api} s={s} locale={locale}
          onNavigate={() => setMeterOpen(false)} navigateLabel={s.backToMap} navigateIcon="map"
          actionLabel={actionLabel} onAction={onAction} actionBusy={actionBusy} onCash={onCash} cashError={cashError} />
      </KeyboardScroll>
    );
  }

  const icon = next ? ICON[next.maneuver] ?? 'arrow-up' : 'navigate';
  const heading = toPickup ? s.navToPickup : stopIdx != null ? s.navToStop(stopIdx + 1) : s.navToDropoff;
  const then = steps[stepIdx + 2] && !arriving ? steps[stepIdx + 2]!.instruction : null;
  const arrival = minutesLeft != null ? new Date(Date.now() + minutesLeft * 60_000).toLocaleTimeString(locale === 'fr' ? 'fr-CA' : 'en-CA', { hour: 'numeric', minute: '2-digit' }) : null;
  return (
    <View style={{ flex: 1, backgroundColor: '#E8EEF3' }}>
      {/* Next manoeuvre: arrow, distance and street, readable at arm's length. */}
      <View style={{ backgroundColor: arriving ? colors.parcel : colors.brand, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Ionicons name={arriving ? 'flag' : icon} size={72} color="#fff" style={!arriving && next && ROTATE[next.maneuver] ? { transform: [{ rotate: ROTATE[next.maneuver]! }] } : undefined} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: '#fff', fontSize: arriving ? 26 : 42, fontWeight: '900', fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>
              {arriving ? (stopIdx != null ? s.arrivingStop(stopIdx + 1) : toPickup ? s.navArrived : s.arrivingDestination) : toNext != null ? km(Math.round(toNext / 10) * 10, locale) : '…'}
            </Text>
            <Text style={{ color: '#fff', fontSize: 22, fontWeight: '700' }} numberOfLines={2}>
              {rerouting ? s.rerouting : arriving ? (toPickup ? trip.pickup_address : stop ? stop.address : trip.dropoff_address) ?? '' : next?.instruction ?? heading}
            </Text>
          </View>
        </View>
        {then ? <Text style={{ color: '#BFDBFE', fontSize: 15 }} numberOfLines={1}>{s.navThen}: {then}</Text> : null}
      </View>
      {routeChange ? (
        <View style={{ backgroundColor: colors.taxi, paddingHorizontal: 16, paddingVertical: 8 }}>
          <Text style={{ color: colors.ink, fontWeight: '800' }}>{routeChangeText(routeChange, s)}</Text>
        </View>
      ) : null}

      {/* Map following the car */}
      <View style={{ flex: 1, overflow: 'hidden' }} onLayout={(e) => setSize({ w: Math.min(1280, Math.round(e.nativeEvent.layout.width)), h: Math.min(1280, Math.round(e.nativeEvent.layout.height)) })}>
        {url && v ? <Image source={{ uri: url }} style={{ position: 'absolute', width: v.width, height: v.height }} /> : null}
        {pts.slice(1).map((b, i) => <Segment key={i} a={pts[i]!} b={b} color={night ? '#60A5FA' : colors.brand} width={8} />)}
        {pin ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: pin.x - 16, top: pin.y - 16, width: 32, height: 32, borderRadius: 16, backgroundColor: toPickup ? colors.brand : colors.parcel, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>{toPickup ? 'A' : stopIdx != null ? stopIdx + 1 : 'B'}</Text>
          </View>
        ) : null}
        {car ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: car.x - 20, top: car.y - 20, width: 40, height: 40, borderRadius: 20, backgroundColor: colors.ink, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', transform: [{ rotate: `${position?.heading ?? 0}deg` }] }}>
            <Ionicons name="navigate" size={20} color="#fff" style={{ transform: [{ rotate: '-45deg' }] }} />
          </View>
        ) : null}
        {/* Voice on / off */}
        <Pressable onPress={() => saveSettings({ voice: !voice })} accessibilityRole="switch" accessibilityState={{ checked: voice }} accessibilityLabel={voice ? s.voiceOn : s.voiceOff}
          style={{ position: 'absolute', right: 12, top: 12, width: 52, height: 52, borderRadius: 26, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line }}>
          <Ionicons name={voice ? 'volume-high' : 'volume-mute'} size={26} color={voice ? colors.brand : colors.muted} />
        </Pressable>
        <SafetyButton position={here} night={night} style={{ position: 'absolute', left: 12, bottom: 12 }} />
        {geo.attribution ? <Text style={{ position: 'absolute', right: 6, bottom: 4, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
      </View>

      {/* Bottom bar: arrival time, minutes and distance left; then the meter (taxi), where to, Exit; then the one button that matters now. */}
      <View style={{ backgroundColor: '#fff', padding: 12, gap: 10, borderTopWidth: 1, borderColor: colors.line }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NavStat value={arrival ?? '…'} label={s.navArrival} color={colors.parcel} />
          <NavStat value={minutesLeft != null ? String(minutesLeft) : '…'} label={s.minutes} />
          <NavStat value={leftOnRoute != null ? km(leftOnRoute, locale) : '…'} label={s.navDistance} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {taxiRunning ? <MeterChip m={meter} s={s} locale={locale} onPress={() => setMeterOpen(true)} /> : null}
          <Text style={{ flex: 1, fontSize: 15, fontWeight: '700', color: colors.brand }} numberOfLines={2}>{heading}</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={s.closeNavigation}
            style={{ paddingHorizontal: 18, height: 52, borderRadius: 26, backgroundColor: colors.dangerSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: colors.danger, fontSize: 17, fontWeight: '800' }}>{s.navExit}</Text>
          </Pressable>
        </View>
        {/* At a stop: "Stop done" sends the navigation on to the next stop or the destination (the meter keeps running). */}
        {stopIdx != null ? <Button title={s.stopDone} variant={arriving ? 'primary' : 'secondary'} onPress={nextStop.done} /> : null}
        {arriving && stopIdx == null && actionLabel && onAction ? <Button title={actionLabel} onPress={onAction} loading={actionBusy} /> : null}
      </View>
    </View>
  );
}
