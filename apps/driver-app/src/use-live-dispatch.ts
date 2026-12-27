import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import * as Location from 'expo-location';
import { applyTripMessage, isActive, type DriverCancelReason, type DropoffPayment, type LiveConnection, type LiveServerMessage, type LiveTrip, type LocationFix, type RouteStop, type Strings, type TransPoClient } from '@transpo/client';
import { colors } from '@transpo/ui';
import { setForegroundSink, startTracking, stopTracking, toFix, type TrackingState } from './background-location';
import { startOfferRing, stopOfferRing } from './offer-ring';
import { clearTripMeter, feedTripMeter, setMeterRelay, startTripMeter, tripMeterPauses, tripMeterReading } from './trip-meter';

/** chained: the driver has a passenger aboard; this ride comes right after that drop-off. */
export interface LiveOffer { trip: LiveTrip; eta_sec: number; expires_at: number; timeout_sec: number; chained?: boolean; /** Parcel picked up on the way, with others already aboard or accepted. */ batched?: boolean }

/** How long "The customer cancelled" and the like stay on the map. */
const NOTICE_MS = 10_000;

/**
 * Driver side of live dispatch: keeps the socket open, streams GPS while online or on a trip
 * (also in the background, see background-location.ts), and exposes the current offer and active trips.
 */
export function useLiveDispatch(api: TransPoClient, online: boolean, s: Strings) {
  const [offer, setOffer] = useState<LiveOffer>();
  const [trips, setTrips] = useState<LiveTrip[]>([]);
  // Courier with several parcels: the stops in the server's order (see runStops).
  const [route, setRoute] = useState<RouteStop[]>([]);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState<'offerExpired' | 'offerCancelled' | 'offerTaken' | 'driverCancelledEnded' | 'driverCancelledRedispatched' | 'customerCancelled'>();
  // News about an offer or a cancel, not a state: it goes away by itself (or on tap, or when going offline).
  useEffect(() => {
    if (!notice) return;
    if (!online) { setNotice(undefined); return; }
    const t = setTimeout(() => setNotice(undefined), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice, online]);
  const clearNotice = useCallback(() => setNotice(undefined), []);
  // Trips just finished, waiting for the driver to rate the customer (or skip).
  const [toRate, setToRate] = useState<LiveTrip[]>([]);
  // Street hails just finished: the payment screen (QR code for card, Apple Pay, Google Pay; or cash).
  const [toPay, setToPay] = useState<LiveTrip[]>([]);
  const conn = useRef<LiveConnection | null>(null);
  const current = useRef<LiveOffer | undefined>(undefined);
  const show = (o: LiveOffer | undefined) => {
    current.current = o; setOffer(o);
    // A new job rings and vibrates until it is answered, withdrawn or expires.
    if (o) startOfferRing(o.expires_at);
    else stopOfferRing();
  };
  useEffect(() => () => stopOfferRing(), []);

  useEffect(() => {
    const c = api.live('driver', {
      onConnection: (up) => {
        setConnected(up);
        // The server assumes a fresh socket is on screen; correct it if we reconnected in the background.
        if (up && AppState.currentState !== 'active') conn.current?.send({ type: 'app_state', state: 'background' });
      },
      onMessage: (m: LiveServerMessage) => {
        if (m.type === 'offer') { setNotice(undefined); show({ trip: m.trip, eta_sec: m.eta_sec, expires_at: m.expires_in_ms != null ? Date.now() + m.expires_in_ms : m.expires_at, timeout_sec: m.timeout_sec, chained: !!m.chained, batched: !!m.batched }); }
        else if (m.type === 'offer_withdrawn') {
          if (current.current?.trip.id !== m.trip_id) return;
          setNotice(m.reason === 'trip_cancelled' ? 'offerCancelled' : m.reason === 'taken' ? 'offerTaken' : 'offerExpired');
          show(undefined);
        } else if (m.type === 'route') setRoute(m.stops);
        else {
          if (m.type === 'hello') setRoute(m.route ?? []);
          // The trip leaves the screen: say why (the driver's own cancel sets its notice below).
          if (m.type === 'trip' && m.trip.status === 'cancelled' && m.trip.cancelled_by !== 'driver') setNotice(m.trip.cancelled_by === 'rider' ? 'customerCancelled' : 'driverCancelledEnded');
          setTrips((list) => applyTripMessage(list, m).filter(isActive));
        }
      },
    });
    conn.current = c;
    setMeterRelay((m) => c.send(m)); // the running meter, for the rider's screen
    return () => { setMeterRelay(null); c.close(); };
  }, [api]);

  // GPS while online or carrying someone: the background task when "always" is allowed,
  // otherwise a foreground watch. Fixes go over the socket while the app is open.
  const tracking = !api.demo && (online || trips.length > 0);
  const [gps, setGps] = useState<TrackingState>('off');
  const [appState, setAppState] = useState<AppStateStatus>((AppState.currentState as AppStateStatus | null) ?? 'active');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setAppState(next);
      // Lets the server push offers while nobody is looking at the screen.
      conn.current?.send({ type: 'app_state', state: next === 'active' ? 'active' : 'background' });
    });
    return () => sub.remove();
  }, []);

  // Coming back to the app (e.g. from Settings after allowing "Always") checks the permission again,
  // so the "Allow Always" notice goes away by itself.
  const [permCheck, setPermCheck] = useState(0);
  useEffect(() => {
    if (!tracking) { setGps('off'); void stopTracking(); return; }
    let cancelled = false;
    startTracking(s, colors.brand).then((st) => { if (!cancelled) setGps(st); }).catch(() => !cancelled && setGps('foreground_only'));
    return () => { cancelled = true; };
  }, [tracking, s, permCheck]);
  const gpsLimited = gps === 'foreground_only' || gps === 'denied';
  useEffect(() => {
    if (!tracking || !gpsLimited) return;
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') setPermCheck((n) => n + 1); });
    return () => sub.remove();
  }, [tracking, gpsLimited]);

  const active = appState === 'active';
  // Where the car is now (for in-app navigation), and the last fix sent.
  const [position, setPosition] = useState<LocationFix>();
  const lastFix = useRef<LocationFix | undefined>(undefined);
  const send = useCallback((f: LocationFix) => {
    lastFix.current = f;
    setPosition(f);
    conn.current?.send({ type: 'location', lat: f.lat, lng: f.lng, heading: f.heading, speed_kmh: f.speed_kmh, accuracy_m: f.accuracy_m });
  }, []);

  /**
   * Send a fresh position now. Called right after the server confirms "online": a fix sent while the
   * mode switch was still on its way is dropped by the server (the driver was still offline there),
   * which showed "GPS position received" as missing until the next 20 s beat.
   */
  const refreshPosition = useCallback(async () => {
    if (api.demo) return;
    const recent = lastFix.current && Date.now() - (lastFix.current.timestamp ?? 0) < 15_000 ? { ...lastFix.current } : undefined;
    if (recent) send(recent);
    const fresh = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).then(toFix)
      .catch(() => (recent ? undefined : Location.getLastKnownPositionAsync().then((x) => (x ? toFix(x) : undefined)).catch(() => undefined)));
    if (fresh) send(fresh);
  }, [api.demo, send]);

  // Online and parked: the OS sends no new fix while the phone doesn't move, so the driver would drop
  // off the dispatch map after a minute. Send a position as soon as the socket is up, then every 20 s.
  useEffect(() => {
    if (!tracking || !active || !connected || api.demo) return;
    let gone = false;
    const beat = async () => {
      const p = lastFix.current && Date.now() - (lastFix.current.timestamp ?? 0) < 120_000
        ? { ...lastFix.current }
        : await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).then(toFix).catch(() => Location.getLastKnownPositionAsync().then((x) => (x ? toFix(x) : undefined)).catch(() => undefined));
      if (!gone && p) send(p);
    };
    void beat();
    const t = setInterval(() => { void beat(); }, 20_000);
    return () => { gone = true; clearInterval(t); };
  }, [tracking, active, connected, api.demo, send]);

  useEffect(() => {
    if (!tracking || !active) return;
    const viaSocket = send;
    if (gps === 'background') {
      if (!connected) return; // the task posts over HTTP meanwhile
      setForegroundSink(viaSocket);
      return () => setForegroundSink(null);
    }
    if (gps !== 'foreground_only') return;
    let sub: Location.LocationSubscription | undefined;
    let stopped = false;
    // Without the background task this watch is the only GPS source, so it also feeds the taxi meter.
    Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 2000, distanceInterval: 0 }, (p) => {
      const f = toFix(p);
      void feedTripMeter([f]);
      viaSocket(f);
    })
      .then((x) => { if (stopped) x.remove(); else sub = x; })
      .catch(() => undefined);
    return () => { stopped = true; sub?.remove(); };
  }, [tracking, active, gps, connected, send]);

  const respond = useCallback((accept: boolean) => {
    const o = current.current;
    if (o) conn.current?.send({ type: 'offer_response', trip_id: o.trip.id, accept });
    show(undefined);
  }, []);

  const advance = useCallback(async (trip: LiveTrip, status: 'arrived' | 'in_progress' | 'picked_up' | 'completed', proof?: { pin?: string; photo_key?: string }, payment?: DropoffPayment) => {
    const taxi = trip.service_type === 'taxi';
    // Taxi: the meter's reading goes with the drop-off; the API checks it and charges the rider.
    const meter = taxi && status === 'completed' ? await tripMeterReading(trip.id) : null;
    const pauses = taxi && status === 'completed' ? await tripMeterPauses(trip.id) : [];
    const next = await api.updateTripStatus(trip.id, status, proof, meter ?? undefined, taxi && status === 'completed' ? payment : undefined, pauses);
    if (taxi && status === 'in_progress') await startTripMeter(trip.id);
    if (status === 'completed') {
      await clearTripMeter(trip.id);
      // A street hail has no rider to rate: its payment screen shows instead (QR code, or the cash receipt).
      if (trip.street_hail) setToPay((l) => [{ ...trip, ...next }, ...l.filter((x) => x.id !== trip.id)].slice(0, 3));
      else setToRate((l) => [{ ...trip, ...next }, ...l.filter((x) => x.id !== trip.id)].slice(0, 3));
    }
    setTrips((list) => list.map((t) => (t.id === next.id ? { ...t, ...next } : t)).filter(isActive));
  }, [api]);

  /** Cancel before pickup with a reason: the trip ends, or goes to another driver. */
  const cancel = useCallback(async (trip: LiveTrip, reason: DriverCancelReason, note?: string) => {
    const r = await api.driverCancelTrip(trip.id, reason, note);
    await clearTripMeter(trip.id);
    setNotice(r.outcome === 'cancelled' ? 'driverCancelledEnded' : 'driverCancelledRedispatched');
    setTrips((list) => list.filter((t) => t.id !== trip.id));
  }, [api]);

  const rated = useCallback((tripId: string) => setToRate((l) => l.filter((x) => x.id !== tripId)), []);
  const paid = useCallback((tripId: string) => setToPay((l) => l.filter((x) => x.id !== tripId)), []);

  return { offer, trips, route, connected, notice, clearNotice, respond, advance, cancel, gps, toRate, rated, toPay, paid, position, refreshPosition };
}
