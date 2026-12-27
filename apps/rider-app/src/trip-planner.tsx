import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { Banner, Chip, Label, colors } from '@transpo/ui';
import { PLACES, km, minutes, toPlace, type Place } from '@transpo/client';
import { routeThrough, type GeoPlace, type GeoProvider, type LatLng, type RoutePreview, type Suggestion } from '@transpo/geo';
import { useApp } from './app-context';
import { MapPreview } from './map';

/** Which field the map tap / search fills: pickup, drop-off, or the stop at that index. */
type End = 'from' | 'to' | number;

/** A stop field on the booking screen: empty until the rider picks a place. */
export interface StopSlot { key: string; place?: Place }
let stopSeq = 0;
export const newStop = (): StopSlot => ({ key: `stop${++stopSeq}` });
/** The stops the rider filled in, in order (empty fields are left out). */
export const filledStops = (stops: StopSlot[]) => stops.flatMap((x) => (x.place ? [x.place] : []));

/**
 * Street address for a GPS point or a map tap. Asks the maps service first; when it has no
 * street address (demo maps, or the key can't geocode), asks the phone (Apple / Google geocoder,
 * free, no key), so the rider sees "123 Rue Principale" and not raw coordinates.
 */
export async function addressAt(geo: GeoProvider, at: LatLng, locale: 'fr' | 'en', fallback: string): Promise<GeoPlace> {
  const fromService = await geo.reverse(at, { locale }).catch(() => undefined);
  if (fromService?.address) return { ...fromService, ...at };
  if (Platform.OS !== 'web') {
    try {
      const [a] = await Location.reverseGeocodeAsync({ latitude: at.lat, longitude: at.lng });
      const street = a ? [a.streetNumber, a.street].filter(Boolean).join(' ') || a.name : null;
      if (a && street) {
        const region = a.region && /^(Quebec|Québec)$/i.test(a.region) ? 'QC' : a.region && /^Ontario$/i.test(a.region) ? 'ON' : a.region;
        const address = [street, a.city ?? a.subregion, [region, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
        return { label: street, address, ...at };
      }
    } catch { /* no phone geocoder: keep what the service gave */ }
  }
  return fromService ?? { label: fallback, ...at };
}

/** Longest wait for a new GPS fix before falling back on the phone's last one. */
const FIX_WAIT_MS = 8_000;

/**
 * The phone's position, quickly: a good fix from the last 30 s is used at once, else a new one is
 * asked for. When that takes too long (indoors, weak signal), the last one from the past 5 min.
 */
async function phonePosition(): Promise<LatLng> {
  const at = (p: Location.LocationObject): LatLng => ({ lat: p.coords.latitude, lng: p.coords.longitude });
  const last = (maxAge: number, requiredAccuracy?: number) =>
    Location.getLastKnownPositionAsync({ maxAge, requiredAccuracy }).catch(() => null);
  const recent = await last(30_000, 100);
  if (recent) return at(recent);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return at(await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('position_timeout')), FIX_WAIT_MS); }),
    ]));
  } catch (e) {
    const old = await last(5 * 60_000);
    if (old) return at(old);
    throw e;
  } finally { clearTimeout(timer); }
}

/**
 * Search-as-you-type address field. Picking a row resolves coordinates and the jurisdiction.
 * What the rider typed stays in the field when the keyboard closes (with its suggestions under
 * it) until they pick a place; the return key picks the first suggestion.
 */
export function AddressField({ label, value, near, active, onFocus, onPick, onError, onLocate, onRemove, onClear, autoFocus }: {
  label: string; value?: Place; near?: LatLng; active: boolean;
  /** Open the keyboard on this field when the screen opens. */
  autoFocus?: boolean;
  /** Pickup and drop-off: "✕" empties the box in one tap and keeps the cursor in it. `left`: the text was deleted by hand, then the rider moved on. */
  onClear?: (left?: boolean) => void;
  /** Stop fields: "✕" removes the stop. */
  onRemove?: () => void;
  onFocus: () => void; onPick: (p: GeoPlace) => Promise<void>; onError: (m?: string) => void;
  /** "My location": finds the phone's place, or undefined after showing why it can't. */
  onLocate?: () => Promise<GeoPlace | undefined>;
}) {
  const { geo, s, locale } = useApp();
  const [text, setText] = useState('');
  /** The rider typed since the last pick: show their text, not the picked place. */
  const [dirty, setDirty] = useState(false);
  const [focused, setFocused] = useState(false);
  const [rows, setRows] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const [locating, setLocating] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  /** Bumped when the rider types or picks a place, so a slow GPS answer never overwrites it. */
  const touched = useRef(0);
  useEffect(() => () => { touched.current++; }, []); // the field is gone (trip reset): drop the answer

  useEffect(() => {
    if (!dirty || !text.trim()) { setRows([]); return; }
    const ctl = new AbortController(), n = ++seq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await geo.search(text, { locale, near, signal: ctl.signal });
        if (n === seq.current) { setRows(r); onError(); }
      } catch (e) {
        if ((e as Error).name !== 'AbortError' && n === seq.current) onError(s.searchFailed);
      } finally { if (n === seq.current) setLoading(false); }
    }, 250);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [text, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  function settle() {
    seq.current++; // drop any search still in flight
    setDirty(false); setText(''); setRows([]);
    Keyboard.dismiss();
  }

  function clear() {
    touched.current++; seq.current++;
    setDirty(false); setText(''); setRows([]); setLoading(false);
    onError(); onClear?.();
    input.current?.focus();
  }

  async function locate() {
    if (!onLocate || locating) return;
    const n = touched.current;
    setLocating(true);
    try {
      const g = await onLocate();
      if (!g || n !== touched.current) return;
      await onPick(g);
      settle();
    } finally { setLocating(false); }
  }

  async function choose(x: Suggestion) {
    touched.current++;
    setLoading(true);
    try {
      await onPick(await geo.resolve(x, { locale }));
      settle();
    } catch { onError(s.searchFailed); } finally { setLoading(false); }
  }

  const quick = PLACES.filter((p) => p.label !== value?.label).slice(0, 4);
  return (
    <View style={{ gap: 6 }}>
      <Label>{label}</Label>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: active ? colors.brand : colors.line, borderRadius: 12, backgroundColor: '#fff', paddingHorizontal: 12 }}>
        <TextInput
          ref={input}
          value={dirty ? text : value?.label ?? ''}
          placeholder={s.searchAddress}
          placeholderTextColor={colors.muted}
          onFocus={() => { setFocused(true); onFocus(); }}
          // Closing the keyboard keeps the typed text; a pickup or drop-off whose text was deleted stays empty.
          onBlur={() => { setFocused(false); if (dirty && !text.trim()) { setDirty(false); setText(''); onClear?.(true); } }}
          onChangeText={(t) => { touched.current++; setText(t); setDirty(true); }}
          onSubmitEditing={() => { if (rows[0]) void choose(rows[0]); }}
          returnKeyType="search"
          autoFocus={autoFocus}
          autoCorrect={false}
          accessibilityLabel={label}
          style={{ flex: 1, paddingVertical: 12, fontSize: 16, color: colors.ink }}
        />
        {loading ? <ActivityIndicator /> : null}
        {onClear && (value || text) ? (
          <Pressable onPress={clear} accessibilityRole="button" accessibilityLabel={`${s.clearField}: ${label}`} hitSlop={10} style={{ paddingLeft: 10, paddingVertical: 8 }}>
            <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: colors.line, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: colors.ink, fontSize: 13, fontWeight: '700' }}>✕</Text>
            </View>
          </Pressable>
        ) : null}
        {onRemove ? (
          <Pressable onPress={onRemove} accessibilityRole="button" accessibilityLabel={`${s.removeStop}: ${label}`} hitSlop={8} style={{ paddingLeft: 8, paddingVertical: 8 }}>
            <Text style={{ color: colors.danger, fontSize: 18, fontWeight: '700' }}>✕</Text>
          </Pressable>
        ) : null}
      </View>
      {!dirty && value ? (
        <Text style={{ color: colors.muted, fontSize: 13 }}>{value.address ?? [value.city, value.side].filter(Boolean).join(', ')}</Text>
      ) : null}
      {dirty && !focused && rows.length > 0 ? <Text style={{ color: colors.brand, fontSize: 13 }}>{s.pickFromList}</Text> : null}
      {dirty && rows.length > 0 ? (
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 12, backgroundColor: '#fff' }}>
          {rows.map((x, i) => (
            <Pressable key={x.id} onPress={() => choose(x)} style={{ padding: 12, borderTopWidth: i ? 1 : 0, borderColor: colors.line }}>
              <Text style={{ fontSize: 15, color: colors.ink }}>{x.label}</Text>
              {x.secondary ? <Text style={{ fontSize: 13, color: colors.muted }}>{x.secondary}</Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      {dirty && text.trim() && !loading && rows.length === 0 ? <Text style={{ color: colors.muted }}>{geo.name === 'demo' ? s.noResultsDemo : s.noResults}</Text> : null}
      {/* Stays in place whether or not the keyboard is open, until the field is filled. */}
      {onLocate && !(dirty && text.trim()) && (focused || locating || !value) ? (
        <Pressable onPress={() => { void locate(); }} disabled={locating} accessibilityRole="button" accessibilityLabel={s.myLocation} accessibilityState={{ busy: locating }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: pressed ? colors.line : '#fff' })}>
          {locating ? <ActivityIndicator /> : <Text style={{ fontSize: 16 }}>📍</Text>}
          <Text style={{ color: colors.brand, fontSize: 16, fontWeight: '600' }}>{locating ? s.locating : s.myLocation}</Text>
        </Pressable>
      ) : null}
      {focused && !(dirty && text.trim()) ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {quick.map((p) => (
            <View key={p.label} style={{ width: '48.5%' }}>
              <Chip label={p.label} hint={`${p.city}, ${p.side}`} onPress={() => choose({ id: p.label, label: p.label, place: p })} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Pickup and drop-off entry for rides and packages: address search, quick picks, current
 * location, tap-to-place on the map, and a driving-route preview. Every place is tagged with
 * its jurisdiction (Gatineau/QC or Ottawa/ON); places outside the service area are refused.
 */
export function TripPlanner({ from, to, onFrom, onTo, onReset, stops, onStops, maxStops = 0, onRoute, here, blank }: {
  from?: Place; to?: Place; /** Undefined when the rider empties the box. */ onFrom: (p?: Place) => void; onTo: (p?: Place) => void;
  /** Taxi stops between pickup and drop-off (leave out for no stops, e.g. packages). */
  stops?: StopSlot[]; onStops?: (s: StopSlot[]) => void;
  /** How many stops the market allows (0 = no "Add a stop"). */
  maxStops?: number;
  /** The route's total (length, duration) each time it is known; undefined while it is not. */
  onRoute?: (r?: RoutePreview) => void;
  /** Fill this end with the phone's position when the screen opens, and start typing in the other one. */
  here?: 'from' | 'to';
  /** With `here`: the customer just started over, so leave the boxes empty and the keyboard closed. */
  blank?: boolean;
  /** "Reset trip": the parent empties pickup and drop-off. */
  onReset?: () => void;
}) {
  const { geo, s, locale } = useApp();
  const [active, setActive] = useState<End>(from || here === 'from' ? 'to' : 'from');
  const [picking, setPicking] = useState(false);
  const [route, setRoute] = useState<RoutePreview>();
  const [routeBusy, setRouteBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** Bumped by "Reset trip" so both fields forget what was typed. */
  const [gen, setGen] = useState(0);

  function reset() {
    cleared.current = true;
    setGen((g) => g + 1); setActive('from'); setPicking(false); setError(undefined); setRoute(undefined);
    Keyboard.dismiss();
    onReset?.();
  }

  const routeCb = useRef(onRoute);
  routeCb.current = onRoute;
  useEffect(() => { routeCb.current?.(route); }, [route]);

  // The end where the rider is: filled quietly (no message when the position is off or outside the area),
  // and never over a place the rider picked in the meantime.
  const picked = useRef({ from, to });
  picked.current = { from, to };
  /** The rider emptied a box: the position found meanwhile must not fill it again. */
  const cleared = useRef(false);
  useEffect(() => {
    if (!here || blank || picked.current[here]) return;
    let gone = false;
    currentPlace().then((g) => {
      const p = g && toPlace(g);
      if (p && !gone && !cleared.current && !picked.current[here]) (here === 'from' ? onFrom : onTo)(p);
    }).catch(() => undefined);
    return () => { gone = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const via = filledStops(stops ?? []);
  const viaKey = via.map((x) => `${x.lat},${x.lng}`).join('|');
  useEffect(() => {
    setRoute(undefined);
    if (!from || !to) return;
    const ctl = new AbortController();
    setRouteBusy(true);
    routeThrough(geo, [from, ...via, to], { signal: ctl.signal })
      .then((r) => { setRoute(r); setError(undefined); })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError(s.routeFailed); })
      .finally(() => setRouteBusy(false));
    return () => ctl.abort();
  }, [from?.lat, from?.lng, to?.lat, to?.lng, viaKey, geo]); // eslint-disable-line react-hooks/exhaustive-deps

  async function set(end: End, g: GeoPlace) {
    const p = toPlace(g);
    if (!p) { setError(s.outsideArea); return; }
    setError(undefined);
    if (end === 'from') { onFrom(p); if (!to) setActive('to'); }
    else if (end === 'to') onTo(p);
    else if (stops && onStops) onStops(stops.map((x, i) => (i === end ? { ...x, place: p } : x)));
  }

  function clearEnd(end: 'from' | 'to', left?: boolean) {
    cleared.current = true;
    if (!left) { setPicking(false); setActive(end); }
    (end === 'from' ? onFrom : onTo)(undefined);
  }

  function addStop() {
    if (!stops || !onStops || stops.length >= maxStops) return;
    onStops([...stops, newStop()]);
    setActive(stops.length);
  }

  function removeStop(i: number) {
    if (!stops || !onStops) return;
    onStops(stops.filter((_, j) => j !== i));
    setPicking(false);
    setActive((a) => (typeof a === 'number' ? (a === i ? 'to' : a > i ? a - 1 : a) : a));
  }

  async function tap(at: LatLng) {
    if (!picking) return;
    await set(active, await addressAt(geo, at, locale, `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`));
    setPicking(false);
  }

  /** Where the phone is, with its street address; undefined when the rider refuses the position. */
  async function currentPlace(): Promise<GeoPlace | undefined> {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) return undefined;
    return addressAt(geo, await phonePosition(), locale, s.myLocation);
  }

  async function locate(): Promise<GeoPlace | undefined> {
    setError(undefined);
    try {
      const g = await currentPlace();
      if (!g) setError(s.locationDenied);
      return g;
    } catch { setError(s.locationFailed); return undefined; }
  }

  const field = (end: 'from' | 'to') => (
    <AddressField key={`${end}${gen}`} label={end === 'from' ? s.from : s.to} value={end === 'from' ? from : to} near={end === 'from' ? to : from}
      active={active === end} autoFocus={!!here && !blank && here !== end && gen === 0} onFocus={() => setActive(end)} onPick={(g) => set(end, g)} onError={setError}
      onClear={(left) => clearEnd(end, left)} onLocate={end === 'from' || here ? locate : undefined} />
  );

  return (
    <View style={{ gap: 12 }}>
      {field('from')}
      {(stops ?? []).map((x, i) => (
        <AddressField key={`${x.key}-${gen}`} label={s.stopN(i + 1)} value={x.place} near={from} active={active === i}
          onFocus={() => setActive(i)} onPick={(g) => set(i, g)} onError={setError} onRemove={() => removeStop(i)} />
      ))}
      {field('to')}
      {onStops && maxStops > 0 && from && to ? (
        stops && stops.length >= maxStops
          ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.maxStops(maxStops)}</Text>
          : (
            <Pressable onPress={addStop} accessibilityRole="button" style={{ paddingVertical: 4, alignSelf: 'flex-start' }}>
              <Text style={{ color: colors.brand, fontWeight: '600' }}>＋ {s.addStop}</Text>
            </Pressable>
          )
      ) : null}
      {via.length ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.stopsMeterNote}</Text> : null}
      {error ? <Banner tone="warn" text={error} /> : null}
      <MapPreview pickup={from} dropoff={to} stops={via} path={route?.path} onTap={picking ? tap : undefined}
        hint={picking ? (active === 'from' ? s.tapMapPickup : active === 'to' ? s.tapMapDropoff : s.tapMapStop) : undefined} />
      {/* The trip's total (every stop included), on its own line so it reads as the trip's distance. */}
      {routeBusy ? <ActivityIndicator style={{ alignSelf: 'flex-start' }} /> : route ? (
        <View accessibilityRole="summary" style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
          <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '800' }}>
            {s.tripTotal}{locale === 'fr' ? ' :' : ':'} {route.approx ? '≈ ' : ''}{km(route.distance_m, locale)} · {minutes(route.duration_s)}
          </Text>
          {route.approx ? <Text style={{ color: colors.muted, fontSize: 12 }}>({s.approxDistance})</Text> : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Pressable onPress={() => setPicking((x) => !x)} accessibilityRole="button" style={{ paddingVertical: 4 }}>
          <Text style={{ color: colors.brand, fontWeight: '600' }}>{picking ? '✕ ' : '📍 '}{s.pickOnMap} ({active === 'from' ? 'A' : active === 'to' ? 'B' : active + 1})</Text>
        </Pressable>
        {onReset && (from || to) ? (
          <Pressable onPress={reset} accessibilityRole="button" style={{ paddingVertical: 4 }}>
            <Text style={{ color: colors.danger, fontWeight: '600' }}>✕ {s.resetTrip}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
