import React, { createContext, useContext, useMemo, useState } from 'react';
import { createClient, t, type Locale, type Strings, type Trip, type TransPoClient } from '@transpo/client';

interface Ctx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  s: Strings;
  api: TransPoClient;

  addTrip: (t: Trip & { summary: string }) => void;
  trips: (Trip & { summary: string })[];
}

const AppContext = createContext<Ctx | null>(null);

/** EXPO_PUBLIC_API_URL points at the TransPo API; leave it unset for demo mode. */
export function AppProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>('fr');
  const [trips, setTrips] = useState<(Trip & { summary: string })[]>([]);
  const api = useMemo(() => createClient({ baseUrl: process.env.EXPO_PUBLIC_API_URL, getUserId: () => process.env.EXPO_PUBLIC_USER_ID }), []);
  const value = useMemo<Ctx>(
    () => ({ locale, setLocale, s: t(locale), api, trips, addTrip: (x) => setTrips((prev) => [x, ...prev]) }),
    [locale, api, trips],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}
