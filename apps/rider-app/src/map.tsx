import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { colors } from '@transpo/ui';
import { RIVER_BORDER, SERVICE_CENTER, fitViewport, fromScreen, toScreen, type LatLng, type Viewport } from '@transpo/geo';
import { useApp } from './app-context';

const HEIGHT = 220;
// The Ottawa River: the official Ottawa/Gatineau border, simplified for drawing.
const RIVER: LatLng[] = RIVER_BORDER.map(([lng, lat]) => ({ lat, lng }));

const AREA_LABELS = [{ text: 'Gatineau (QC)', at: { lat: 45.462, lng: -75.72 } }, { text: 'Ottawa (ON)', at: { lat: 45.395, lng: -75.7 } }];

/** A straight line between two screen points, drawn as a rotated View (no SVG dependency). */
function Segment({ a, b, color, width }: { a: { x: number; y: number }; b: { x: number; y: number }; color: string; width: number }) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 0.5) return null;
  return (
    <View pointerEvents="none" style={{
      position: 'absolute', left: (a.x + b.x) / 2 - len / 2, top: (a.y + b.y) / 2 - width / 2, width: len, height: width,
      backgroundColor: color, borderRadius: width / 2, transform: [{ rotate: `${Math.atan2(b.y - a.y, b.x - a.x)}rad` }],
    }} />
  );
}

function Polyline({ v, path, color, width }: { v: Viewport; path: LatLng[]; color: string; width: number }) {
  const pts = path.map((p) => toScreen(v, p));
  return <>{pts.slice(1).map((b, i) => <Segment key={i} a={pts[i]!} b={b} color={color} width={width} />)}</>;
}

function Pin({ v, at, label, color }: { v: Viewport; at: LatLng; label: string; color: string }) {
  const p = toScreen(v, at);
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: p.x - 13, top: p.y - 13, width: 26, height: 26, borderRadius: 13, backgroundColor: color, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontWeight: '800', fontSize: 12 }}>{label}</Text>
    </View>
  );
}

/** The driver: a car dot with an arrow pointing where they are heading. */
function DriverMarker({ v, at, heading, label }: { v: Viewport; at: LatLng; heading?: number | null; label: string }) {
  const p = toScreen(v, at);
  return (
    <View pointerEvents="none" accessibilityLabel={label} style={{ position: 'absolute', left: p.x - 16, top: p.y - 16, width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ position: 'absolute', width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(15,23,42,0.18)' }} />
      <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: colors.ink, borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
        transform: [{ rotate: `${heading ?? 0}deg` }] }}>
        <Text style={{ color: '#fff', fontSize: 10, fontWeight: '900', marginTop: -2 }}>{heading != null ? '▲' : '●'}</Text>
      </View>
    </View>
  );
}

/** True when a point sits outside the middle 80% of the map (time to recentre). */
function nearEdge(v: Viewport, at: LatLng): boolean {
  const p = toScreen(v, at);
  return p.x < v.width * 0.1 || p.x > v.width * 0.9 || p.y < v.height * 0.1 || p.y > v.height * 0.9;
}

/**
 * Map with pickup (A) and drop-off (B) pins and the route. Tapping reports the coordinate
 * under the finger. The base map is a static image from the provider (no native map SDK,
 * so it runs in Expo Go and on web); demo mode draws a schematic with the river.
 */
export function MapPreview({ pickup, dropoff, stops, path, onTap, hint, driver, heading, trail, height = HEIGHT, follow }: {
  pickup?: LatLng; dropoff?: LatLng; path?: LatLng[];
  /** Stops between pickup and drop-off, numbered 1, 2, 3 on the map. */
  stops?: LatLng[];
  onTap?: (p: LatLng) => void; hint?: string;
  /** Map height in points (default 220). */
  height?: number;
  /** Live trip: frame only the driver and where they are heading (pickup, then drop-off), closer in. */
  follow?: LatLng;
  /** Live trip: the driver's position, heading and where they have driven. */
  driver?: LatLng | null; heading?: number | null; trail?: LatLng[];
}) {
  const { geo, s } = useApp();
  const held = useRef<{ key: string; v: Viewport } | undefined>(undefined);
  const [width, setWidth] = useState(0);
  const [zoomDelta, setZoomDelta] = useState(0);
  /** The base image loaded / failed (no map key on the server answers 404): keep the drawn map then. */
  const [img, setImg] = useState<{ url: string; ok: boolean }>();
  const HEIGHT_ = height;
  const pts = (follow ? [follow] : [pickup, ...(stops ?? []), dropoff]).filter((p): p is LatLng => !!p);
  useEffect(() => setZoomDelta(0), [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng]);
  if (driver) pts.push(driver);
  const fit = fitViewport(path && path.length > 1 && !follow ? [...pts, ...path] : pts, width || 1, HEIGHT_, SERVICE_CENTER);
  let v: Viewport = { ...fit, zoom: Math.max(8, Math.min(17, fit.zoom + zoomDelta)) };
  if (driver) {
    // Keep the map still while the car moves inside it: a new base image only when the driver
    // nears the edge (each static map image is a paid request).
    const key = `${width}|${HEIGHT_}|${pickup?.lat},${pickup?.lng}|${dropoff?.lat},${dropoff?.lng}|${follow?.lat},${follow?.lng}|${zoomDelta}`;
    if (!held.current || held.current.key !== key || nearEdge(held.current.v, driver)) held.current = { key, v };
    v = held.current.v;
  }
  const url = width > 0 ? geo.mapImageUrl(v) : undefined;
  // Once one image fails, don't ask again for each new framing (each request is paid when it works).
  const failed = !!url && img?.ok === false;
  const showImage = !!url && img?.url === url && img.ok;

  function press(e: GestureResponderEvent) {
    if (!onTap) return;
    const { locationX, locationY } = e.nativeEvent;
    onTap(fromScreen(v, locationX, locationY));
  }

  return (
    <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{ height: HEIGHT_, borderRadius: 12, overflow: 'hidden', backgroundColor: '#E8EEF3', borderWidth: 1, borderColor: colors.line }}>
      {width > 0 ? (
        // Responder events (not Pressable) so locationX/Y are view-relative on native and web alike.
        <View style={{ flex: 1 }} onStartShouldSetResponder={() => !!onTap} onResponderRelease={press} accessibilityHint={hint}>
          {/* The drawn map (river + area names) sits under the image and shows whenever there is no image. */}
          {showImage ? null : <Polyline v={v} path={RIVER} color="#9CC3E6" width={10} />}
          {url && !failed ? (
            <Image source={{ uri: url }} style={{ position: 'absolute', width, height: HEIGHT_ }}
              onLoad={() => setImg({ url, ok: true })} onError={() => setImg({ url, ok: false })} />
          ) : null}
          {path && path.length > 1 ? <Polyline v={v} path={path} color={colors.brand} width={4} /> : null}
          {trail && trail.length > 1 ? <Polyline v={v} path={trail} color={colors.ink} width={3} /> : null}
          {pickup ? <Pin v={v} at={pickup} label="A" color={colors.brand} /> : null}
          {stops?.map((x, i) => <Pin key={i} v={v} at={x} label={String(i + 1)} color={colors.ink} />)}
          {dropoff ? <Pin v={v} at={dropoff} label="B" color={colors.parcel} /> : null}
          {driver ? <DriverMarker v={v} at={driver} heading={heading} label={s.yourDriver} /> : null}
          {showImage ? null : AREA_LABELS.map((a) => {
            const p = toScreen(v, a.at);
            return <Text key={a.text} pointerEvents="none" style={{ position: 'absolute', left: p.x - 60, top: p.y - 8, width: 120, textAlign: 'center', color: colors.muted, fontWeight: '600', fontSize: 12 }}>{a.text}</Text>;
          })}
        </View>
      ) : null}
      {hint ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 8, left: 8, right: 56, backgroundColor: 'rgba(15,23,42,0.8)', borderRadius: 8, padding: 6 }}>
          <Text style={{ color: '#fff', fontSize: 13 }}>{hint}</Text>
        </View>
      ) : null}
      <View style={{ position: 'absolute', right: 8, top: 8, gap: 6 }}>
        {(['+', '−'] as const).map((k) => (
          <Pressable key={k} onPress={() => setZoomDelta((z) => z + (k === '+' ? 1 : -1))} accessibilityLabel={k === '+' ? s.zoomIn : s.zoomOut}
            style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line }}>
            <Text style={{ fontSize: 20, color: colors.ink }}>{k}</Text>
          </Pressable>
        ))}
      </View>
      {geo.attribution && showImage ? <Text style={{ position: 'absolute', right: 6, bottom: 4, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
    </View>
  );
}
