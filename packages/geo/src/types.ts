export interface LatLng { lat: number; lng: number }

/** A place the rider picked: from search, from a map tap, or from the quick list. */
export interface GeoPlace extends LatLng {
  /** Short name shown in the field, e.g. "Rideau Centre" or "123 Rue Principale". */
  label: string;
  /** Full formatted address, when the provider has one. */
  address?: string;
}

/** One autocomplete row. Coordinates may be missing until the row is picked (Mapbox, Google). */
export interface Suggestion {
  id: string;
  label: string;
  secondary?: string;
  place?: GeoPlace;
}

export interface RoutePreview {
  distance_m: number;
  duration_s: number;
  /** Driving path, simplified for drawing. */
  path: LatLng[];
  /**
   * True when no road route was available (demo maps, no vendor key): the distance is the
   * straight line × 1.3 and the path a straight line, so apps label it as an estimate.
   */
  approx?: boolean;
  /** Turn-by-turn steps, when asked for (`steps: true`): driver navigation inside the app. */
  steps?: RouteStep[];
}

/** One manoeuvre of a driving route, in the language asked for. */
export interface RouteStep {
  /** e.g. "Tournez à droite sur Boulevard Maloney O" / "Turn right onto ...". */
  instruction: string;
  /** Vendor-neutral manoeuvre: turn_left, turn_right, slight_left, straight, uturn, roundabout, merge, ramp, arrive, depart... */
  maneuver: string;
  /** Length of this step. */
  distance_m: number;
  /** Where the step starts (the manoeuvre point) and ends. */
  start: LatLng;
  end: LatLng;
}

export interface RouteOptions { signal?: AbortSignal; steps?: boolean; locale?: 'fr' | 'en' }

export interface SearchOptions {
  locale?: 'fr' | 'en';
  /** Bias results toward this point (usually the other end of the trip, or the map centre). */
  near?: LatLng;
  signal?: AbortSignal;
  /**
   * Autocomplete billing session, chosen by the caller. A server that searches for many riders
   * passes each rider's token; without one the provider keeps its own (one rider per provider).
   */
  session?: string;
}

export interface MapImageRequest {
  center: LatLng;
  /** Web-mercator zoom on 512 px tiles (Mapbox convention). */
  zoom: number;
  width: number;
  height: number;
  /** Dark map, for driving at night. */
  night?: boolean;
}

/**
 * Everything the apps need from a maps vendor. Swap vendors by swapping the provider;
 * screens never call a vendor API directly.
 */
export interface GeoProvider {
  readonly name: 'demo' | 'mapbox' | 'google' | 'api';
  search(query: string, opts?: SearchOptions): Promise<Suggestion[]>;
  /** Turns a suggestion into a place with coordinates (ends the billing session). */
  resolve(s: Suggestion, opts?: SearchOptions): Promise<GeoPlace>;
  reverse(at: LatLng, opts?: SearchOptions): Promise<GeoPlace>;
  route(from: LatLng, to: LatLng, opts?: RouteOptions): Promise<RoutePreview>;
  /** Base map image URL for a viewport, or undefined when the provider has no tiles (demo). */
  mapImageUrl(req: MapImageRequest): string | undefined;
  /** Attribution text the vendor's terms require next to the map and results. */
  readonly attribution?: string;
}
