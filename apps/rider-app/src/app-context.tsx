import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { applyTripMessage, createClient, t, type LiveTrip, type Locale, type Strings, type Trip, type TransPoClient } from '@transpo/client';

type SavedTrip = Trip & { summary: string };

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;

  addTrip: (t: SavedTrip) => void;
  trips: SavedTrip[];
  /** Live status of trips by id, fed by the websocket (simulated in demo mode). */
  live: Record<string, LiveTrip & { eta_sec?: number | null }>;
  liveConnected: boolean;
  cancelTrip: (id: string) => Promise<void>;
}

const AppContext = createContext<Ctx | null>(null);

/** EXPO_PUBLIC_API_URL points at the TransPo API; leave it unset for demo mode. */
export function AppProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [trips, setTrips] = useState<SavedTrip[]>([]);
  const [live, setLive] = useState<Ctx['live']>({});
  const [liveConnected, setLiveConnected] = useState(false);
  const api = useMemo(() => createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL, getUserId: () => process.env.EXPO_PUBLIC_USER_ID }), []);

  useEffect(() => {
    const conn = api.live('rider', {
      onConnection: setLiveConnected,
      onMessage: (m) => {
        setLive((prev) => {
          const list = applyTripMessage(Object.values(prev), m);
          const next = Object.fromEntries(list.map((x) => [x.id, { ...prev[x.id], ...x }]));
          if (m.type === 'driver_location' && next[m.trip_id]) next[m.trip_id] = { ...next[m.trip_id]!, eta_sec: m.eta_sec };
          return next;
        });
        if (m.type === 'trip') setTrips((prev) => prev.map((x) => (x.id === m.trip.id ? { ...x, status: m.trip.status } : x)));
      },
    });
    return () => conn.close();
  }, [api]);

  const cancelTrip = useCallback(async (id: string) => {
    const tr = await api.cancelTrip(id);
    setLive((prev) => ({ ...prev, [id]: { ...prev[id], ...tr } }));
    setTrips((prev) => prev.map((x) => (x.id === id ? { ...x, status: tr.status } : x)));
  }, [api]);

  const value = useMemo<Ctx>(
    () => ({ locale, setLocale, s: t(locale), api, trips, addTrip: (x) => setTrips((prev) => [x, ...prev]), live, liveConnected, cancelTrip }),
    [locale, api, trips, live, liveConnected, cancelTrip],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
