import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { Banner, Chip, Label, colors } from '@transpo/ui';
import { PLACES, km, minutes, toPlace, type Place } from '@transpo/client';
import type { GeoPlace, GeoProvider, LatLng, RoutePreview, Suggestion } from '@transpo/geo';
import { useApp } from './app-context';
import { MapPreview } from './map';

type End = 'from' | 'to';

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


/**
 * Search-as-you-type address field. Picking a row resolves coordinates and the jurisdiction.
 * What the rider typed stays in the field when the keyboard closes (with its suggestions under
 * it) until they pick a place; the return key picks the first suggestion.
 */
function AddressField({ label, value, near, active, onFocus, onPick, onError, extra }: {
  label: string; value?: Place; near?: LatLng; active: boolean;
  onFocus: () => void; onPick: (p: GeoPlace) => Promise<void>; onError: (m?: string) => void; extra?: React.ReactNode;
}) {
  const { geo, s, locale } = useApp();
  const [text, setText] = useState('');
  /** The rider typed since the last pick: show their text, not the picked place. */
  const [dirty, setDirty] = useState(false);
  const [focused, setFocused] = useState(false);
  const [rows, setRows] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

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

  async function choose(x: Suggestion) {
    setLoading(true);
    try {
      await onPick(await geo.resolve(x, { locale }));
      seq.current++; // drop any search still in flight
      setDirty(false); setText(''); setRows([]);
      Keyboard.dismiss();
    } catch { onError(s.searchFailed); } finally { setLoading(false); }
  }

  const quick = PLACES.filter((p) => p.label !== value?.label).slice(0, 4);
  return (
    <View style={{ gap: 6 }}>
      <Label>{label}</Label>
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: active ? colors.brand : colors.line, borderRadius: 12, backgroundColor: '#fff', paddingHorizontal: 12 }}>
        <TextInput
          value={dirty ? text : value?.label ?? ''}
          placeholder={s.searchAddress}
          placeholderTextColor={colors.muted}
          onFocus={() => { setFocused(true); onFocus(); }}
          // Closing the keyboard keeps the typed text; an emptied field shows the picked place again.
          onBlur={() => { setFocused(false); if (!text.trim()) setDirty(false); }}
          onChangeText={(t) => { setText(t); setDirty(true); }}
          onSubmitEditing={() => { if (rows[0]) void choose(rows[0]); }}
          returnKeyType="search"
          autoCorrect={false}
          accessibilityLabel={label}
          style={{ flex: 1, paddingVertical: 12, fontSize: 16, color: colors.ink }}
        />
        {loading ? <ActivityIndicator /> : null}
      </View>
      {!dirty && value ? (
        <Text style={{ color: colors.muted, fontSize: 13 }}>{value.address ?? `${value.city}, ${value.side}`}</Text>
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
      {focused && !(dirty && text.trim()) ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {extra}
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
export function TripPlanner({ from, to, onFrom, onTo, onReset }: {
  from?: Place; to?: Place; onFrom: (p: Place) => void; onTo: (p: Place) => void;
  /** "Reset trip": the parent empties pickup and drop-off. */
  onReset?: () => void;
}) {
  const { geo, s, locale } = useApp();
  const [active, setActive] = useState<End>(from ? 'to' : 'from');
  const [picking, setPicking] = useState(false);
  const [route, setRoute] = useState<RoutePreview>();
  const [routeBusy, setRouteBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** Bumped by "Reset trip" so both fields forget what was typed. */
  const [gen, setGen] = useState(0);

  function reset() {
    setGen((g) => g + 1); setActive('from'); setPicking(false); setError(undefined); setRoute(undefined);
    Keyboard.dismiss();
    onReset?.();
  }

  useEffect(() => {
    setRoute(undefined);
    if (!from || !to) return;
    const ctl = new AbortController();
    setRouteBusy(true);
    geo.route(from, to, { signal: ctl.signal })
      .then((r) => { setRoute(r); setError(undefined); })
      .catch((e) => { if ((e as Error).name !== 'AbortError') setError(s.routeFailed); })
      .finally(() => setRouteBusy(false));
    return () => ctl.abort();
  }, [from?.lat, from?.lng, to?.lat, to?.lng, geo]); // eslint-disable-line react-hooks/exhaustive-deps

  async function set(end: End, g: GeoPlace) {
    const p = toPlace(g);
    if (!p) { setError(s.outsideArea); return; }
    setError(undefined);
    if (end === 'from') { onFrom(p); if (!to) setActive('to'); } else onTo(p);
  }

  async function tap(at: LatLng) {
    if (!picking) return;
    await set(active, await addressAt(geo, at, locale, `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`));
    setPicking(false);
  }

  async function myLocation() {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) { setError(s.locationDenied); return; }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      await set('from', await addressAt(geo, at, locale, s.myLocation));
    } catch { setError(s.locationDenied); }
  }

  return (
    <View style={{ gap: 12 }}>
      <AddressField key={`from${gen}`} label={s.from} value={from} near={to} active={active === 'from'} onFocus={() => setActive('from')} onPick={(g) => set('from', g)} onError={setError}
        extra={<View style={{ width: '48.5%' }}><Chip label={`📍 ${s.myLocation}`} onPress={myLocation} /></View>} />
      <AddressField key={`to${gen}`} label={s.to} value={to} near={from} active={active === 'to'} onFocus={() => setActive('to')} onPick={(g) => set('to', g)} onError={setError} />
      {error ? <Banner tone="warn" text={error} /> : null}
      <MapPreview pickup={from} dropoff={to} path={route?.path} onTap={picking ? tap : undefined}
        hint={picking ? (active === 'from' ? s.tapMapPickup : s.tapMapDropoff) : undefined} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Pressable onPress={() => setPicking((x) => !x)} accessibilityRole="button" style={{ paddingVertical: 6 }}>
          <Text style={{ color: colors.brand, fontWeight: '600' }}>{picking ? '✕ ' : '📍 '}{s.pickOnMap} ({active === 'from' ? 'A' : 'B'})</Text>
        </Pressable>
        {routeBusy ? <ActivityIndicator /> : route ? (
          <Text style={{ color: colors.muted }}>{km(route.distance_m, locale)} · {minutes(route.duration_s)}</Text>
        ) : null}
      </View>
      {onReset && (from || to) ? (
        <Pressable onPress={reset} accessibilityRole="button" style={{ paddingVertical: 6, alignSelf: 'flex-start' }}>
          <Text style={{ color: colors.danger, fontWeight: '600' }}>✕ {s.resetTrip}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
