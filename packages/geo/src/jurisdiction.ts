import type { LatLng } from './types';

/**
 * Service-area boundaries. These mirror db/seeds/0001_ottawa_gatineau.sql exactly so the
 * app and the API agree. The API (PostGIS) stays the source of truth for pricing; the app
 * uses this to label places, gate the airport toggle, and price in demo mode.
 * Rings are [lng, lat] like WKT.
 */
export const SERVICE_AREAS = [
  {
    city: 'Gatineau', side: 'QC', codes: ['CA-QC-GATINEAU', 'CA-QC', 'CA'],
    ring: [[-75.95, 45.47], [-75.75, 45.435], [-75.71, 45.428], [-75.69, 45.432], [-75.6, 45.46], [-75.45, 45.52], [-75.45, 45.7], [-75.95, 45.7], [-75.95, 45.47]],
  },
  {
    city: 'Ottawa', side: 'ON', codes: ['CA-ON-OTTAWA', 'CA-ON', 'CA'],
    ring: [[-76.35, 45.0], [-75.25, 45.0], [-75.25, 45.5], [-75.45, 45.515], [-75.6, 45.455], [-75.69, 45.428], [-75.71, 45.424], [-75.75, 45.431], [-75.95, 45.465], [-76.35, 45.55], [-76.35, 45.0]],
  },
] as const;

export type Side = 'QC' | 'ON';

export interface Jurisdiction {
  city: 'Gatineau' | 'Ottawa';
  side: Side;
  /** Most specific first, same order as the API's jurisdiction chain. */
  codes: string[];
}

function inRing(p: LatLng, ring: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Which city/province a point falls in, or null when it is outside the service area. */
export function resolveJurisdiction(p: LatLng): Jurisdiction | null {
  for (const a of SERVICE_AREAS) {
    if (inRing(p, a.ring)) return { city: a.city, side: a.side, codes: [...a.codes] };
  }
  return null;
}

/** Centre of the service area (between Parliament Hill and the Gatineau shore). */
export const SERVICE_CENTER: LatLng = { lat: 45.4275, lng: -75.7 };
/** [minLng, minLat, maxLng, maxLat] around both cities, for search restriction. */
export const SERVICE_BBOX = [-76.35, 45.0, -75.25, 45.7] as const;
