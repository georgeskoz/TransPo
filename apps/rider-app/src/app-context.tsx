import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createClient, t, type Account, type Locale, type Strings, type Trip, type TransPoClient } from '@transpo/client';
import { deviceStore } from './session-store';
import { createGeoProvider, type GeoProvider } from '@transpo/geo';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;
  /** Address search, reverse geocoding, routes and base map. Demo gazetteer when no key is set. */
  geo: GeoProvider;
  /** undefined while the stored session is loading, null when signed out. */
  account: Account | null | undefined;
  setAccount: (a: Account | null) => void;
  reloadAccount: () => Promise<void>;
  signOut: () => Promise<void>;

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
  const [account, setAccount] = useState<Account | null>();
  const api = useMemo(() => createClient({
    baseUrl: process.env.EXPO_PUBLIC_API_URL,
    role: 'rider',
    store: deviceStore('transpo.rider.session'),
    onSignedOut: () => { setAccount(null); setTrips([]); },
  }), []);

  const geo = useMemo(() => createGeoProvider({
    provider: process.env.EXPO_PUBLIC_MAP_PROVIDER,
    googleKey: process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY,
    mapboxToken: process.env.EXPO_PUBLIC_MAPBOX_TOKEN,
  }), []);

  const reloadAccount = useCallback(async () => {
    const session = await api.auth.restore();
    setAccount(session?.user ?? null);
    if (session?.user.locale) setLocale(session.user.locale === 'en-CA' ? 'en' : 'fr');
  }, [api]);
  useEffect(() => { reloadAccount().catch(() => setAccount(null)); }, [reloadAccount]);

  const value = useMemo<Ctx>(
    () => ({
      locale, setLocale, s: t(locale), api, geo, account, setAccount, reloadAccount,
      signOut: () => api.auth.signOut(),
      trips, addTrip: (x) => setTrips((prev) => [x, ...prev]),
    }),
    [locale, api, geo, account, reloadAccount, trips],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
