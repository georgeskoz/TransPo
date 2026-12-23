import { SERVICE_BBOX, SERVICE_CENTER, resolveJurisdiction } from './jurisdiction';
import { decodePolyline, haversineM, thin } from './viewport';
import type { GeoPlace, GeoProvider, LatLng, MapImageRequest, RouteOptions, RoutePreview, RouteStep, SearchOptions, Suggestion } from './types';

type Fetch = typeof fetch;

export class GeoError extends Error {
  constructor(public code: 'network' | 'not_found' | 'provider', detail?: string) { super(detail ?? code); }
}

async function json<T>(f: Fetch, url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try { res = await f(url, init); } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new GeoError('network', (e as Error).message);
  }
  if (!res.ok) throw new GeoError('provider', `${res.status} ${await res.text().catch(() => '')}`.trim());
  return res.json() as Promise<T>;
}

/** RFC 4122 v4 id, used as the autocomplete billing session token. */
function uuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** One token per search, renewed once a suggestion is resolved, as both vendors bill per session. */
function sessions() {
  let token = uuid();
  return { get: () => token, end: () => { token = uuid(); } };
}

function straightRoute(a: LatLng, b: LatLng): RoutePreview {
  // Same 1.3 road factor and 30 km/h as the demo quote, so the preview and the price agree.
  const distance_m = Math.round(haversineM(a, b) * 1.3);
  const path = Array.from({ length: 11 }, (_, i) => ({ lat: a.lat + ((b.lat - a.lat) * i) / 10, lng: a.lng + ((b.lng - a.lng) * i) / 10 }));
  return { distance_m, duration_s: Math.round((distance_m / 1000 / 30) * 3600), path, approx: true };
}

/** Demo navigation: one step straight to the destination. */
function straightSteps(a: LatLng, b: LatLng, distance_m: number, locale: 'fr' | 'en' = 'fr'): RouteStep[] {
  return [
    { instruction: locale === 'en' ? 'Head to the destination' : 'Dirigez-vous vers la destination', maneuver: 'depart', distance_m, start: a, end: b },
    { instruction: locale === 'en' ? 'You have arrived' : 'Vous êtes arrivé', maneuver: 'arrive', distance_m: 0, start: b, end: b },
  ];
}

/** Google Routes maneuver names to ours. */
export function googleManeuver(m: string | undefined): string {
  if (!m) return 'straight';
  const x = m.toLowerCase();
  if (x.startsWith('roundabout')) return 'roundabout';
  if (x.startsWith('ramp')) return 'ramp';
  if (x.startsWith('fork')) return x.endsWith('left') ? 'slight_left' : 'slight_right';
  if (x.startsWith('uturn')) return 'uturn';
  return { turn_left: 'turn_left', turn_right: 'turn_right', turn_slight_left: 'slight_left', turn_slight_right: 'slight_right', turn_sharp_left: 'sharp_left', turn_sharp_right: 'sharp_right', merge: 'merge', depart: 'depart', straight: 'straight', name_change: 'straight', ferry: 'ferry' }[x] ?? 'straight';
}

/** Mapbox maneuver type + modifier to ours. */
export function mapboxManeuver(type: string, modifier?: string): string {
  if (type === 'arrive' || type === 'depart' || type === 'merge') return type;
  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn' || type === 'exit roundabout' || type === 'exit rotary') return 'roundabout';
  if (type === 'on ramp' || type === 'off ramp') return 'ramp';
  const m = (modifier ?? 'straight').replace(' ', '_');
  return m === 'left' ? 'turn_left' : m === 'right' ? 'turn_right' : m === 'uturn' ? 'uturn' : m;
}

function coordLabel(p: LatLng) {
  const j = resolveJurisdiction(p);
  return `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}${j ? ` · ${j.city}` : ''}`;
}

// ----------------------------------------------------------------------------- demo

/** Approximate coordinates of well-known places, for demo mode and quick picks. */
export const GAZETTEER: (GeoPlace & { aliases?: string[] })[] = [
  { label: 'Casino du Lac-Leamy', address: '1 Boul. du Casino, Gatineau, QC', lat: 45.4416, lng: -75.7314 },
  { label: 'Musée canadien de l’histoire', address: '100 Rue Laurier, Gatineau, QC', lat: 45.43, lng: -75.7092, aliases: ['Canadian Museum of History'] },
  { label: 'Les Promenades Gatineau', address: '1100 Boul. Maloney O, Gatineau, QC', lat: 45.4846, lng: -75.6556 },
  { label: 'Parliament Hill', address: '111 Wellington St, Ottawa, ON', lat: 45.4236, lng: -75.7009, aliases: ['Colline du Parlement'] },
  { label: 'Rideau Centre', address: '50 Rideau St, Ottawa, ON', lat: 45.4255, lng: -75.6925, aliases: ['Centre Rideau'] },
  { label: 'Ottawa Airport (YOW)', address: '1000 Airport Pkwy, Ottawa, ON', lat: 45.3225, lng: -75.6692, aliases: ['Aéroport d’Ottawa', 'YOW'] },
  { label: 'Lansdowne Park', address: '1015 Bank St, Ottawa, ON', lat: 45.4019, lng: -75.6835, aliases: ['Parc Lansdowne'] },
  { label: 'University of Ottawa', address: '75 Laurier Ave E, Ottawa, ON', lat: 45.4231, lng: -75.6831, aliases: ['Université d’Ottawa', 'uOttawa'] },
  { label: 'Ottawa Train Station (VIA Rail)', address: '200 Tremblay Rd, Ottawa, ON', lat: 45.4166, lng: -75.6517, aliases: ['Gare d’Ottawa'] },
  { label: 'Bayshore Shopping Centre', address: '100 Bayshore Dr, Ottawa, ON', lat: 45.3497, lng: -75.8063 },
  { label: 'Place d’Orléans', address: '110 Place d’Orléans Dr, Ottawa, ON', lat: 45.4785, lng: -75.5167 },
];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ’']/g, '').toLowerCase();
const COORDS = /^\s*(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)\s*$/;

/** A stable point in Gatineau (Hull and Gatineau sectors) for a typed address, in demo mode. */
export function demoSpot(text: string): LatLng {
  let h = 2166136261;
  for (const c of fold(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const a = ((h & 0xffff) / 0xffff) * 2 * Math.PI, r = 0.004 + ((h >>> 16) / 0xffff) * 0.012;
  return { lat: +(45.47 + r * Math.sin(a)).toFixed(5), lng: +(-75.72 + r * 1.4 * Math.cos(a)).toFixed(5) };
}

export function demoProvider(): GeoProvider {
  const asSuggestion = (p: GeoPlace): Suggestion => ({ id: p.label, label: p.label, secondary: p.address, place: { label: p.label, address: p.address, lat: p.lat, lng: p.lng } });
  return {
    name: 'demo',
    async search(q) {
      const m = COORDS.exec(q);
      if (m) { const p = { lat: Number(m[1]), lng: Number(m[2]) }; return [{ id: q, label: coordLabel(p), place: { ...p, label: coordLabel(p) } }]; }
      const words = fold(q).split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      const hits = GAZETTEER.filter((p) => {
        const hay = fold([p.label, p.address ?? '', ...(p.aliases ?? [])].join(' '));
        return words.every((w) => hay.includes(w));
      }).slice(0, 6).map(asSuggestion);
      // Demo mode has no real geocoder: any other address the rider types is still usable,
      // placed at a stable spot in Gatineau so the price and the trip can be tried out.
      if (!hits.length && q.trim().length >= 3) {
        const label = q.trim();
        const at = demoSpot(label);
        return [{ id: `demo:${label}`, label, secondary: 'Gatineau, QC · démo / demo', place: { label, address: `${label}, Gatineau, QC`, ...at } }];
      }
      return hits;
    },
    async resolve(s) {
      if (!s.place) throw new GeoError('not_found');
      return s.place;
    },
    async reverse(at) {
      const near = GAZETTEER.map((p) => ({ p, d: haversineM(p, at) })).sort((a, b) => a.d - b.d)[0];
      if (near && near.d < 250) return { label: near.p.label, address: near.p.address, ...at };
      return { label: coordLabel(at), ...at };
    },
    async route(a, b, o = {}) {
      const r = straightRoute(a, b);
      return o.steps ? { ...r, steps: straightSteps(a, b, r.distance_m, o.locale) } : r;
    },
    mapImageUrl: () => undefined,
  };
}

// ----------------------------------------------------------------------------- Mapbox

/** Mapbox Search Box API (suggest/retrieve/reverse), Directions v5, Static Images. */
export function mapboxProvider(token: string, f: Fetch = fetch): GeoProvider {
  const api = 'https://api.mapbox.com';
  const session = sessions();
  const bbox = SERVICE_BBOX.join(',');
  type Feature = { geometry: { coordinates: [number, number] }; properties: { name: string; full_address?: string; place_formatted?: string } };
  const toPlace = (x: Feature): GeoPlace => ({
    label: x.properties.name, address: x.properties.full_address ?? x.properties.place_formatted,
    lng: x.geometry.coordinates[0], lat: x.geometry.coordinates[1],
  });
  return {
    name: 'mapbox',
    attribution: '© Mapbox © OpenStreetMap',
    async search(q, o: SearchOptions = {}) {
      if (!q.trim()) return [];
      const near = o.near ?? SERVICE_CENTER;
      const u = new URLSearchParams({
        q, access_token: token, session_token: o.session ?? session.get(), language: o.locale ?? 'fr', country: 'ca', limit: '6',
        proximity: `${near.lng},${near.lat}`, bbox, types: 'poi,address,street,place,neighborhood',
      });
      const r = await json<{ suggestions: { mapbox_id: string; name: string; full_address?: string; place_formatted?: string }[] }>(
        f, `${api}/search/searchbox/v1/suggest?${u}`, { signal: o.signal });
      return r.suggestions.map((x) => ({ id: x.mapbox_id, label: x.name, secondary: x.full_address ?? x.place_formatted }));
    },
    async resolve(s, o: SearchOptions = {}) {
      if (s.place) return s.place;
      const u = new URLSearchParams({ access_token: token, session_token: o.session ?? session.get(), language: o.locale ?? 'fr' });
      const r = await json<{ features: Feature[] }>(f, `${api}/search/searchbox/v1/retrieve/${encodeURIComponent(s.id)}?${u}`, { signal: o.signal });
      if (!o.session) session.end();
      const x = r.features[0];
      if (!x) throw new GeoError('not_found');
      return toPlace(x);
    },
    async reverse(at, o: SearchOptions = {}) {
      const u = new URLSearchParams({ access_token: token, longitude: String(at.lng), latitude: String(at.lat), language: o.locale ?? 'fr', limit: '1' });
      const r = await json<{ features: Feature[] }>(f, `${api}/search/searchbox/v1/reverse?${u}`, { signal: o.signal });
      const x = r.features[0];
      // Keep the exact tapped point: the pin is where the rider wants to be picked up.
      return x ? { ...toPlace(x), ...at } : { label: coordLabel(at), ...at };
    },
    async route(a, b, o = {}) {
      const u = new URLSearchParams({ access_token: token, geometries: 'geojson', overview: o.steps ? 'full' : 'simplified' });
      if (o.steps) { u.set('steps', 'true'); u.set('language', o.locale ?? 'fr'); }
      type MbStep = { distance: number; geometry?: { coordinates: [number, number][] }; maneuver: { type: string; modifier?: string; instruction: string; location: [number, number] } };
      const r = await json<{ routes: { distance: number; duration: number; geometry: { coordinates: [number, number][] }; legs?: { steps: MbStep[] }[] }[] }>(
        f, `${api}/directions/v5/mapbox/driving/${a.lng},${a.lat};${b.lng},${b.lat}?${u}`, { signal: o.signal });
      const x = r.routes[0];
      if (!x) throw new GeoError('not_found', 'no_route');
      const out: RoutePreview = { distance_m: Math.round(x.distance), duration_s: Math.round(x.duration), path: thin(x.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })), o.steps ? 400 : undefined) };
      if (o.steps) {
        out.steps = (x.legs ?? []).flatMap((l) => l.steps).map((st) => {
          const [lng, lat] = st.maneuver.location;
          const last = st.geometry?.coordinates.at(-1) ?? st.maneuver.location;
          return { instruction: st.maneuver.instruction, maneuver: mapboxManeuver(st.maneuver.type, st.maneuver.modifier), distance_m: Math.round(st.distance), start: { lat, lng }, end: { lat: last[1], lng: last[0] } };
        });
      }
      return out;
    },
    mapImageUrl({ center, zoom, width, height, night }: MapImageRequest) {
      const w = Math.min(1280, Math.round(width)), h = Math.min(1280, Math.round(height));
      return `${api}/styles/v1/mapbox/${night ? 'navigation-night-v1' : 'streets-v12'}/static/${center.lng.toFixed(6)},${center.lat.toFixed(6)},${zoom}/${w}x${h}@2x?access_token=${token}`;
    },
  };
}

// ----------------------------------------------------------------------------- Google

/** Static Maps styling for the night map (dark blue-grey, muted labels, no shops). */
const GOOGLE_NIGHT = [
  'element:geometry|color:0x2b303b', 'element:labels.text.fill|color:0xa9b4c6', 'element:labels.text.stroke|color:0x1b1f27',
  'feature:poi.business|visibility:off', 'feature:poi.park|element:geometry|color:0x26332f',
  'feature:road|element:geometry|color:0x434b5b', 'feature:road.highway|element:geometry|color:0x5a6580',
  'feature:transit|visibility:off', 'feature:water|element:geometry|color:0x18222f',
];

/** Google Places API (New) autocomplete + details, Geocoding (reverse), Routes API, Static Maps. */
export function googleProvider(key: string, f: Fetch = fetch): GeoProvider {
  const session = sessions();
  const [minLng, minLat, maxLng, maxLat] = SERVICE_BBOX;
  const headers = (mask?: string): Record<string, string> => ({
    'content-type': 'application/json', 'X-Goog-Api-Key': key, ...(mask ? { 'X-Goog-FieldMask': mask } : {}),
  });
  return {
    name: 'google',
    attribution: 'Google',
    async search(q, o: SearchOptions = {}) {
      if (!q.trim()) return [];
      const near = o.near ?? SERVICE_CENTER;
      const r = await json<{ suggestions?: { placePrediction?: { placeId: string; text: { text: string }; structuredFormat?: { mainText: { text: string }; secondaryText?: { text: string } } } }[] }>(
        f, 'https://places.googleapis.com/v1/places:autocomplete', {
          method: 'POST', headers: headers(), signal: o.signal,
          body: JSON.stringify({
            input: q, sessionToken: o.session ?? session.get(), languageCode: o.locale ?? 'fr', includedRegionCodes: ['ca'],
            origin: { latitude: near.lat, longitude: near.lng },
            locationRestriction: { rectangle: { low: { latitude: minLat, longitude: minLng }, high: { latitude: maxLat, longitude: maxLng } } },
          }),
        });
      return (r.suggestions ?? []).flatMap((x) => {
        const p = x.placePrediction;
        if (!p) return [];
        return [{ id: p.placeId, label: p.structuredFormat?.mainText.text ?? p.text.text, secondary: p.structuredFormat?.secondaryText?.text }];
      });
    },
    async resolve(s, o: SearchOptions = {}) {
      if (s.place) return s.place;
      const u = new URLSearchParams({ sessionToken: o.session ?? session.get(), languageCode: o.locale ?? 'fr' });
      const r = await json<{ displayName?: { text: string }; formattedAddress?: string; location?: { latitude: number; longitude: number } }>(
        f, `https://places.googleapis.com/v1/places/${encodeURIComponent(s.id)}?${u}`,
        { headers: headers('id,displayName,formattedAddress,location'), signal: o.signal });
      if (!o.session) session.end();
      if (!r.location) throw new GeoError('not_found');
      return { label: r.displayName?.text ?? s.label, address: r.formattedAddress, lat: r.location.latitude, lng: r.location.longitude };
    },
    async reverse(at, o: SearchOptions = {}) {
      const u = new URLSearchParams({ latlng: `${at.lat},${at.lng}`, key, language: o.locale ?? 'fr' });
      const r = await json<{ status: string; error_message?: string; results: { formatted_address: string; types?: string[] }[] }>(
        f, `https://maps.googleapis.com/maps/api/geocode/json?${u}`, { signal: o.signal });
      // REQUEST_DENIED (Geocoding API not enabled for the key) etc. is an error, not "no address":
      // the app then asks the phone's own geocoder instead of showing coordinates.
      if (r.status !== 'OK' && r.status !== 'ZERO_RESULTS') throw new GeoError('provider', `${r.status} ${r.error_message ?? ''}`.trim());
      // A street address first, not the neighbourhood or the city.
      const street = ['street_address', 'premise', 'subpremise', 'establishment', 'point_of_interest', 'route'];
      const x = r.results.find((y) => y.types?.some((k) => street.includes(k))) ?? r.results[0];
      if (!x) return { label: coordLabel(at), ...at };
      return { label: x.formatted_address.split(',')[0]!, address: x.formatted_address, ...at };
    },
    async route(a, b, o = {}) {
      const ll = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
      type GLoc = { latLng?: { latitude: number; longitude: number } };
      type GStep = { distanceMeters?: number; startLocation?: GLoc; endLocation?: GLoc; navigationInstruction?: { maneuver?: string; instructions?: string } };
      const mask = 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline'
        + (o.steps ? ',routes.legs.steps.distanceMeters,routes.legs.steps.startLocation,routes.legs.steps.endLocation,routes.legs.steps.navigationInstruction' : '');
      const r = await json<{ routes?: { distanceMeters: number; duration: string; polyline: { encodedPolyline: string }; legs?: { steps?: GStep[] }[] }[] }>(
        f, 'https://routes.googleapis.com/directions/v2:computeRoutes', {
          method: 'POST', signal: o.signal,
          headers: headers(mask),
          body: JSON.stringify({ origin: ll(a), destination: ll(b), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE', ...(o.steps ? { languageCode: o.locale ?? 'fr' } : {}) }),
        });
      const x = r.routes?.[0];
      if (!x) throw new GeoError('not_found', 'no_route');
      const out: RoutePreview = { distance_m: x.distanceMeters, duration_s: parseInt(x.duration, 10), path: thin(decodePolyline(x.polyline.encodedPolyline), o.steps ? 400 : undefined) };
      if (o.steps) {
        const pt = (l: GLoc | undefined, d: LatLng) => (l?.latLng ? { lat: l.latLng.latitude, lng: l.latLng.longitude } : d);
        const steps = (x.legs ?? []).flatMap((l) => l.steps ?? []).map((st) => ({
          instruction: st.navigationInstruction?.instructions ?? '', maneuver: googleManeuver(st.navigationInstruction?.maneuver),
          distance_m: Math.round(st.distanceMeters ?? 0), start: pt(st.startLocation, a), end: pt(st.endLocation, b),
        }));
        steps.push({ instruction: o.locale === 'en' ? 'You have arrived' : 'Vous êtes arrivé', maneuver: 'arrive', distance_m: 0, start: b, end: b });
        out.steps = steps;
      }
      return out;
    },
    mapImageUrl({ center, zoom, width, height, night }: MapImageRequest) {
      // Google tiles are 256 px, so its zoom is one more than ours. Max 640×640 at scale 2.
      const w = Math.min(640, Math.round(width)), h = Math.min(640, Math.round(height));
      const u = new URLSearchParams({ center: `${center.lat.toFixed(6)},${center.lng.toFixed(6)}`, zoom: String(zoom + 1), size: `${w}x${h}`, scale: '2', key });
      if (night) for (const x of GOOGLE_NIGHT) u.append('style', x);
      return `https://maps.googleapis.com/maps/api/staticmap?${u}`;
    },
  };
}

// ----------------------------------------------------------------------------- TransPo API

/**
 * Maps through the TransPo API (`/v1/geo/*`): the vendor key stays on the server, where it can be
 * locked to the server's IP, and the API applies its own rate limits. Same answers as the vendor
 * provider the server is configured with.
 */
export function apiProvider(baseUrl: string, f: Fetch = fetch, attribution?: string): GeoProvider {
  const base = baseUrl.replace(/\/$/, '');
  const session = sessions();
  const q = (p: Record<string, string | number | undefined>) =>
    new URLSearchParams(Object.entries(p).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]]))).toString();
  return {
    name: 'api',
    attribution,
    async search(text, o: SearchOptions = {}) {
      if (!text.trim()) return [];
      return json<Suggestion[]>(f, `${base}/v1/geo/search?${q({ q: text, lat: o.near?.lat, lng: o.near?.lng, locale: o.locale, session: o.session ?? session.get() })}`, { signal: o.signal });
    },
    async resolve(s, o: SearchOptions = {}) {
      if (s.place) return s.place;
      const r = await json<GeoPlace>(f, `${base}/v1/geo/place/${encodeURIComponent(s.id)}?${q({ label: s.label, locale: o.locale, session: o.session ?? session.get() })}`, { signal: o.signal });
      if (!o.session) session.end();
      return r;
    },
    reverse(at, o: SearchOptions = {}) {
      return json<GeoPlace>(f, `${base}/v1/geo/reverse?${q({ lat: at.lat, lng: at.lng, locale: o.locale })}`, { signal: o.signal });
    },
    route(a, b, o = {}) {
      return json<RoutePreview>(f, `${base}/v1/geo/route?${q({ from: `${a.lat},${a.lng}`, to: `${b.lat},${b.lng}`, ...(o.steps ? { steps: 1, locale: o.locale } : {}) })}`, { signal: o.signal });
    },
    mapImageUrl({ center, zoom, width, height, night }: MapImageRequest) {
      return `${base}/v1/geo/map?${q({ lat: center.lat.toFixed(5), lng: center.lng.toFixed(5), zoom, w: Math.round(width), h: Math.round(height), night: night ? 1 : undefined })}`;
    },
  };
}

export interface GeoConfig {
  /** google | mapbox | demo | api. `api` goes through the TransPo API (production: the key stays on the server). */
  provider?: string;
  /** TransPo API base URL, for provider `api`. */
  apiUrl?: string;
  /** Attribution to show with provider `api` (the server's vendor, e.g. "Google"). */
  attribution?: string;
  mapboxToken?: string;
  googleKey?: string;
  fetchImpl?: Fetch;
}

/** Picks the configured vendor, falling back to demo when its key is missing. */
export function createGeoProvider(c: GeoConfig = {}): GeoProvider {
  // Wrapped so `fetch` is looked up at call time and keeps its `this` (RN and browsers need that).
  const f: Fetch = c.fetchImpl ?? ((input, init) => fetch(input, init));
  if (c.provider === 'api' && c.apiUrl) return apiProvider(c.apiUrl, f, c.attribution);
  if (c.provider === 'google' && c.googleKey) return googleProvider(c.googleKey, f);
  if (c.provider === 'mapbox' && c.mapboxToken) return mapboxProvider(c.mapboxToken, f);
  if (!c.provider && c.mapboxToken) return mapboxProvider(c.mapboxToken, f);
  if (!c.provider && c.googleKey) return googleProvider(c.googleKey, f);
  return demoProvider();
}

/**
 * Driving route through several points in order (pickup, stops, drop-off): each leg is routed
 * and the legs are joined (distance, time, path and steps), so every provider supports stops.
 */
export async function routeThrough(geo: GeoProvider, points: LatLng[], opts: RouteOptions = {}): Promise<RoutePreview> {
  if (points.length <= 2) return geo.route(points[0]!, points[points.length - 1]!, opts);
  const legs = await Promise.all(points.slice(1).map((b, i) => geo.route(points[i]!, b, opts)));
  return {
    distance_m: legs.reduce((n, l) => n + l.distance_m, 0),
    duration_s: legs.reduce((n, l) => n + l.duration_s, 0),
    path: legs.flatMap((l, i) => (i ? l.path.slice(1) : l.path)),
    ...(legs.some((l) => l.approx) ? { approx: true } : {}),
    ...(opts.steps ? { steps: legs.flatMap((l) => l.steps ?? []) } : {}),
  };
}
