import { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { colors } from '@transpo/ui';
import type { LocationFix } from '@transpo/client';
import { SERVICE_CENTER, toScreen, type LatLng, type Viewport } from '@transpo/geo';
import { useDriver } from './driver-context';

const HEIGHT = 220;
const ZOOM = 14;

/**
 * Home screen map: the streets around the car, with the car on it. A static image from the map
 * provider (through the API), refreshed only when the car nears the edge, since each image is a
 * paid request. Offline (no GPS stream), it uses the phone's last known position.
 */
export function HomeMap({ position, online }: { position?: LocationFix; online: boolean }) {
  const { geo, s } = useDriver();
  const [width, setWidth] = useState(0);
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
  let v: Viewport | undefined;
  if (width > 0) {
    const centre = here ?? SERVICE_CENTER;
    const h = held.current;
    const nearEdge = (vp: Viewport) => {
      const q = toScreen(vp, centre);
      return q.x < vp.width * 0.2 || q.x > vp.width * 0.8 || q.y < vp.height * 0.2 || q.y > vp.height * 0.8;
    };
    held.current = !h || h.width !== width || nearEdge(h) ? { center: centre, zoom: ZOOM, width, height: HEIGHT } : h;
    v = held.current;
  }
  const url = v ? geo.mapImageUrl({ center: v.center, zoom: v.zoom, width: v.width, height: v.height }) : undefined;
  const car = v && here ? toScreen(v, here) : null;

  return (
    <View style={{ height: HEIGHT, borderRadius: 14, overflow: 'hidden', backgroundColor: '#E8EEF3', borderWidth: 1, borderColor: colors.line }}
      onLayout={(e) => setWidth(Math.min(1280, Math.round(e.nativeEvent.layout.width)))}>
      {url && v ? <Image source={{ uri: url }} style={{ position: 'absolute', width: v.width, height: v.height }} accessibilityIgnoresInvertColors /> : null}
      {car ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: car.x - 18, top: car.y - 18, width: 36, height: 36, borderRadius: 18,
          backgroundColor: online ? colors.ink : colors.muted, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
          transform: [{ rotate: `${position?.heading ?? 0}deg` }] }}>
          <Text style={{ color: '#fff', fontSize: 14, fontWeight: '900', marginTop: -2 }}>{position?.heading != null ? '▲' : '●'}</Text>
        </View>
      ) : null}
      {!here ? (
        <View style={{ position: 'absolute', left: 8, top: 8, backgroundColor: '#fff', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.mapWaitingGps}</Text>
        </View>
      ) : null}
      {geo.attribution ? <Text style={{ position: 'absolute', right: 6, bottom: 4, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
    </View>
  );
}
