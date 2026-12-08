import React, { createContext, useContext, useMemo, useState } from 'react';
import { createClient, t, type Locale, type Strings, type Trip, type TransPoClient } from '@transpo/client';
import { createGeoProvider, type GeoProvider } from '@transpo/geo';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** Address search, reverse geocoding, routes and base map. Demo gazetteer when no key is set. */
  geo: GeoProvider;

  addTrip: (t: Trip & { summary: string }) => void;
  trips: (Trip & { summary: string })[];
}

const AppContext = createContext<Ctx | null>(null);

/**
 * EXPO_PUBLIC_API_URL points at the TransPo API; leave it unset for demo mode.
 * Maps: EXPO_PUBLIC_MAP_PROVIDER = google | mapbox, with EXPO_PUBLIC_GOOGLE_MAPS_KEY or EXPO_PUBLIC_MAPBOX_TOKEN.
 * Without a key the app uses the built-in demo places and a schematic map.
 */
export function AppProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [trips, setTrips] = useState<(Trip & { summary: string })[]>([]);
  const api = useMemo(() => createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL, getUserId: () => process.env.EXPO_PUBLIC_USER_ID }), []);
  const geo = useMemo(() => createGeoProvider({
    provider: process.env.EXPO_PUBLIC_MAP_PROVIDER,
    googleKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY,
    mapboxToken: process.env.EXPO_PUBLIC_MAPBOX_TOKEN,
  }), []);
  const value = useMemo<Ctx>(
    () => ({ locale, setLocale, s: t(locale), api, geo, trips, addTrip: (x) => setTrips((prev) => [x, ...prev]) }),
    [locale, api, geo, trips],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
