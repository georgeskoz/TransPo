import { useCallback, useEffect, useRef, useState } from 'react';
import * as Location from 'expo-location';
import { applyTripMessage, isActive, type LiveConnection, type LiveServerMessage, type LiveTrip, type TransPoClient } from '@transpo/client';

export interface LiveOffer { trip: LiveTrip; eta_sec: number; expires_at: number; timeout_sec: number }

/**
 * Driver side of live dispatch: keeps the socket open, streams GPS while online or on a trip,
 * and exposes the current offer and active trips.
 */
export function useLiveDispatch(api: TransPoClient, online: boolean) {
  const [offer, setOffer] = useState<LiveOffer>();
  const [trips, setTrips] = useState<LiveTrip[]>([]);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState<'offerExpired' | 'offerCancelled'>();
  const conn = useRef<LiveConnection | null>(null);
  const current = useRef<LiveOffer | undefined>(undefined);
  const show = (o: LiveOffer | undefined) => { current.current = o; setOffer(o); };

  useEffect(() => {
    const c = api.live('driver', {
      onConnection: setConnected,
      onMessage: (m: LiveServerMessage) => {
        if (m.type === 'offer') { setNotice(undefined); show({ trip: m.trip, eta_sec: m.eta_sec, expires_at: m.expires_at, timeout_sec: m.timeout_sec }); }
        else if (m.type === 'offer_withdrawn') {
          if (current.current?.trip.id !== m.trip_id) return;
          setNotice(m.reason === 'trip_cancelled' ? 'offerCancelled' : 'offerExpired');
          show(undefined);
        } else setTrips((list) => applyTripMessage(list, m).filter(isActive));
      },
    });
    conn.current = c;
    return () => c.close();
  }, [api]);

  // GPS: every ~5 s / 25 m while online or carrying someone.
  const tracking = !api.demo && (online || trips.length > 0);
  useEffect(() => {
    if (!tracking) return;
    let sub: Location.LocationSubscription | undefined;
    let stopped = false;
    (async () => {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted || stopped) return;
      sub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 25 },
        (p) => conn.current?.send({ type: 'location', lat: p.coords.latitude, lng: p.coords.longitude, heading: p.coords.heading ?? undefined }),
      );
      if (stopped) sub.remove();
    })().catch(() => undefined);
    return () => { stopped = true; sub?.remove(); };
  }, [tracking]);

  const respond = useCallback((accept: boolean) => {
    const o = current.current;
    if (o) conn.current?.send({ type: 'offer_response', trip_id: o.trip.id, accept });
    show(undefined);
  }, []);

  const advance = useCallback(async (trip: LiveTrip, status: 'arrived' | 'in_progress' | 'picked_up' | 'completed', proof?: { pin?: string; photo_key?: string }) => {
    const next = await api.updateTripStatus(trip.id, status, proof);
    setTrips((list) => list.map((t) => (t.id === next.id ? { ...t, ...next } : t)).filter(isActive));
  }, [api]);

  return { offer, trips, connected, notice, respond, advance };
}
