import type { LatLng } from './types';

/** Web-mercator helpers on 512 px tiles (Mapbox GL zoom). Google zoom = this zoom + 1. */
const TILE = 512;

export function project(p: LatLng, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const s = Math.sin((p.lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}

export function unproject(pt: { x: number; y: number }, zoom: number): LatLng {
  const size = TILE * 2 ** zoom;
  const lng = (pt.x / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * pt.y) / size;
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(n)), lng };
}

export interface Viewport { center: LatLng; zoom: number; width: number; height: number }

/** Screen position (px from top-left) of a coordinate inside the viewport. */
export function toScreen(v: Viewport, p: LatLng) {
  const c = project(v.center, v.zoom), q = project(p, v.zoom);
  return { x: q.x - c.x + v.width / 2, y: q.y - c.y + v.height / 2 };
}

/** Coordinate under a tap at (x, y) px from the top-left of the viewport. */
export function fromScreen(v: Viewport, x: number, y: number): LatLng {
  const c = project(v.center, v.zoom);
  return unproject({ x: c.x + x - v.width / 2, y: c.y + y - v.height / 2 }, v.zoom);
}

/** Smallest whole-number zoom view (capped) that shows every point with `pad` px of margin. */
export function fitViewport(points: LatLng[], width: number, height: number, fallback: LatLng, pad = 40, maxZoom = 15): Viewport {
  if (points.length === 0) return { center: fallback, zoom: 11, width, height };
  if (points.length === 1) return { center: points[0]!, zoom: Math.min(14, maxZoom), width, height };
  const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
  const sw = { lat: Math.min(...lats), lng: Math.min(...lngs) }, ne = { lat: Math.max(...lats), lng: Math.max(...lngs) };
  let zoom = maxZoom;
  for (; zoom > 3; zoom--) {
    const a = project(sw, zoom), b = project(ne, zoom);
    if (b.x - a.x <= width - 2 * pad && a.y - b.y <= height - 2 * pad) break;
  }
  const a = project(sw, zoom), b = project(ne, zoom);
  return { center: unproject({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, zoom), zoom, width, height };
}

/** Keeps at most `max` evenly spaced points (plus both ends) so the route draws cheaply. */
export function thin(path: LatLng[], max = 80): LatLng[] {
  if (path.length <= max) return path;
  const step = (path.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => path[Math.round(i * step)]!);
}

export function haversineM(a: LatLng, b: LatLng) {
  const R = 6_371_000, r = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Decodes a Google encoded polyline (precision 5). */
export function decodePolyline(str: string, precision = 5): LatLng[] {
  const out: LatLng[] = [], f = 10 ** precision;
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let shift = 0, result = 0, b: number;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    out.push({ lat: lat / f, lng: lng / f });
  }
  return out;
}
