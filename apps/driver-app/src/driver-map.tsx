import { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Location from 'expo-location';
import { colors } from '@transpo/ui';
import type { LiveTrip, LocationFix } from '@transpo/client';
import { SERVICE_CENTER, fitViewport, fromScreen, routeThrough, thin, toScreen, type LatLng, type RoutePreview, type Viewport } from '@transpo/geo';
import { useDriver } from './driver-context';
import { useNightMap } from './device-settings';
import { Segment } from './navigation';

const HOME_ZOOM = 14;
/** Largest map image the provider serves (it is scaled down on screen). */
const MAX_PX = 1280;

/** What the map shows besides the car: a ride offer or a trip, with its pins and route. */
export interface MapFocus {
  /** Changes when the route must be fetched again (offer id, trip id + leg). */
  key: string;
  /** Pickup, stops, drop-off, in order (the route is drawn through them). */
  pickup: LatLng; stops: LatLng[]; dropoff: LatLng;
  /** Before pickup: also the car's way to the pickup (drawn darker). */
  showApproach: boolean;
}

export function focusOf(trip: LiveTrip, key: string): MapFocus {
  const before = trip.status === 'requested' || trip.status === 'matched' || trip.status === 'arrived';
  return { key, pickup: trip.pickup, stops: trip.stops ?? [], dropoff: trip.dropoff, showApproach: before };
}

/** Driving routes for a focus: car to pickup, and the trip itself (one request each, cached per key). */
export function useFocusRoutes(focus: MapFocus | undefined, car: LatLng | undefined): { approach?: RoutePreview; trip?: RoutePreview } {
  const { geo } = useDriver();
  const [r, setR] = useState<{ key: string; approach?: RoutePreview; trip?: RoutePreview }>();
  const hasCar = !!car;
  const carRef = useRef(car);
  carRef.current = car;
  useEffect(() => {
    if (!focus) return;
    let gone = false;
    const key = focus.key;
    setR({ key });
    routeThrough(geo, [focus.pickup, ...focus.stops, focus.dropoff])
      .then((trip) => { if (!gone) setR((x) => ({ ...(x?.key === key ? x : { key }), trip })); }).catch(() => undefined);
    const from = carRef.current;
    if (focus.showApproach && from) {
      geo.route(from, focus.pickup)
        .then((approach) => { if (!gone) setR((x) => ({ ...(x?.key === key ? x : { key }), approach })); }).catch(() => undefined);
    }
    return () => { gone = true; };
  }, [focus?.key, hasCar, geo]); // eslint-disable-line react-hooks/exhaustive-deps
  return r && focus && r.key === focus.key ? { approach: r.approach, trip: r.trip } : {};
}

function Pin({ at, kind, label }: { at: { x: number; y: number }; kind: 'pickup' | 'dropoff' | 'stop'; label?: string }) {
  const size = 30;
  const bg = kind === 'pickup' ? colors.brand : kind === 'dropoff' ? colors.ink : '#475569';
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: at.x - size / 2, top: at.y - size / 2, width: size, height: size,
      borderRadius: kind === 'dropoff' ? 6 : size / 2, backgroundColor: bg, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
      shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 4 }}>
      {kind === 'pickup' ? <Ionicons name="person" size={14} color="#fff" />
        : kind === 'dropoff' ? <View style={{ width: 8, height: 8, backgroundColor: '#fff' }} />
        : <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>{label}</Text>}
    </View>
  );
}

/**
 * The driver's home screen map, filling the whole screen like the big ride apps. With nothing
 * going on it follows the car (a new image only when the car nears the edge: each image is a
 * paid request). With a ride offer or a trip it frames the pickup and the drop-off, draws the
 * route and leaves room for the card at the bottom (`bottomInset`) and the buttons at the top.
 */
export function DriverMap({ position, online, focus, routes, topInset = 0, bottomInset = 0 }: {
  position?: LocationFix; online: boolean; focus?: MapFocus; routes?: { approach?: RoutePreview; trip?: RoutePreview };
  topInset?: number; bottomInset?: number;
}) {
  const { geo, s } = useDriver();
  const dark = useNightMap();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [last, setLast] = useState<LatLng>();
  const held = useRef<Viewport | undefined>(undefined);

  // No live position yet (offline, or before the first fix): ask the phone once, without prompting.
  useEffect(() => {
    if (position) return;
    let gone = false;
    Location.getForegroundPermissionsAsync()
      .then((p) => (p.granted ? Location.getLastKnownPositionAsync() : null))
      .then((x) => { if (!gone && x) setLast({ lat: x.coords.latitude, lng: x.coords.longitude }); })
      .catch(() => undefined);
    return () => { gone = true; };
  }, [position, online]);

  const here: LatLng | undefined = position ? { lat: position.lat, lng: position.lng } : last;
  const w = Math.min(MAX_PX, size.w), h = Math.min(MAX_PX, size.h);

  let v: Viewport | undefined;
  if (w > 0 && h > 0) {
    if (focus) {
      // Frame every point in the part of the screen the card doesn't cover, then move the centre
      // down so that framed area sits above the card.
      const visible = Math.max(160, h - topInset - bottomInset);
      const pts = [focus.pickup, ...focus.stops, focus.dropoff, ...(focus.showApproach && here ? [here] : [])];
      const fit = fitViewport(pts, w, visible, SERVICE_CENTER, 48, 16);
      const tmp: Viewport = { center: fit.center, zoom: fit.zoom, width: w, height: h };
      const centre = fromScreen(tmp, w / 2, h / 2 + (bottomInset - topInset) / 2);
      v = { center: centre, zoom: fit.zoom, width: w, height: h };
      held.current = undefined;
    } else {
      const centre = here ?? SERVICE_CENTER;
      const prev = held.current;
      const nearEdge = (vp: Viewport) => {
        const q = toScreen(vp, centre);
        return q.x < vp.width * 0.2 || q.x > vp.width * 0.8 || q.y < vp.height * 0.2 || q.y > vp.height * 0.7;
      };
      held.current = !prev || prev.width !== w || prev.height !== h || nearEdge(prev) ? { center: centre, zoom: HOME_ZOOM, width: w, height: h } : prev;
      v = held.current;
    }
  }
  const url = v ? geo.mapImageUrl({ center: v.center, zoom: v.zoom, width: v.width, height: v.height, night: dark }) : undefined;
  const car = v && here ? toScreen(v, here) : null;
  const line = (path: LatLng[] | undefined) => (v && path ? thin(path, 120).map((p) => toScreen(v!, p)) : []);
  const tripPts = line(routes?.trip?.path ?? (focus ? [focus.pickup, ...focus.stops, focus.dropoff] : undefined));
  const approachPts = line(focus?.showApproach ? routes?.approach?.path : undefined);

  return (
    <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden', backgroundColor: dark ? '#1F2937' : '#E8EEF3' }}
      onLayout={(e) => setSize({ w: Math.round(e.nativeEvent.layout.width), h: Math.round(e.nativeEvent.layout.height) })}>
      {url && v ? <Image source={{ uri: url }} style={{ position: 'absolute', left: 0, top: 0, width: size.w, height: size.h }} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
      {approachPts.slice(1).map((b, i) => <Segment key={`a${i}`} a={approachPts[i]!} b={b} color={dark ? '#CBD5E1' : '#334155'} width={5} />)}
      {tripPts.slice(1).map((b, i) => <Segment key={`t${i}`} a={tripPts[i]!} b={b} color={dark ? '#60A5FA' : colors.brand} width={6} />)}
      {v && focus ? (
        <>
          {focus.stops.map((x, i) => <Pin key={i} at={toScreen(v!, x)} kind="stop" label={String(i + 1)} />)}
          <Pin at={toScreen(v, focus.dropoff)} kind="dropoff" />
          <Pin at={toScreen(v, focus.pickup)} kind="pickup" />
        </>
      ) : null}
      {car ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: car.x - 22, top: car.y - 22, width: 44, height: 44, borderRadius: 22,
          backgroundColor: online ? colors.ink : colors.muted, borderWidth: 4, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
          shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 6,
          transform: [{ rotate: `${position?.heading ?? 0}deg` }] }}>
          <Ionicons name="navigate" size={20} color="#fff" style={{ transform: [{ rotate: '-45deg' }] }} />
        </View>
      ) : null}
      {!here && !focus ? (
        <View style={{ position: 'absolute', alignSelf: 'center', top: '45%', backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 }}>
          <Text style={{ color: colors.muted, fontSize: 14 }}>{s.mapWaitingGps}</Text>
        </View>
      ) : null}
      {geo.attribution ? <Text style={{ position: 'absolute', left: 8, bottom: bottomInset + 4, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
    </View>
  );
}
