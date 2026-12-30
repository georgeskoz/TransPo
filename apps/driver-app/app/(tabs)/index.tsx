import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Animated, Easing, Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Label, RatingPrompt, Screen, Segmented, colors, useKeyboardOverlap, useRevealInput } from '@transpo/ui';
import { ApiError, errorText, money, nextStep, runStops, type DriverMode, type DriverReadiness, type InspectionForm, type LiveTrip } from '@transpo/client';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { inspectionStatusText, needsInspection } from '@/src/inspection-status';
import { useDriver } from '@/src/driver-context';
import { useLiveDispatch } from '@/src/use-live-dispatch';
import { inClosedArea, useTaxiClosedAreas } from '@/src/closed-areas';
import { ActiveTripCard, OfferCard, stepLabel } from '@/src/live-cards';
import { RunList } from '@/src/run-list';
import { StreetHailPay } from '@/src/street-hail';
import { NavigationView, headingTo } from '@/src/navigation';
import { navigationUrl, useDeviceSettings, useNightMap } from '@/src/device-settings';
import { SafetyButton } from '@/src/safety';
import { DriverMap, focusOf, useFocusRoutes } from '@/src/driver-map';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

export default function HomeScreen() {
  const { s, api, driver, setDriver, locale, pushState, workMode: picked, setWorkMode, goOnlineAs, setGoOnlineAs, keepAwake, offline, offlinePending, syncDriver } = useDriver();
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(undefined), 12_000);
    return () => clearTimeout(t);
  }, [notice]);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [actions, setActions] = useState(false);
  const night = useNightMap();
  const [sheetH, setSheetH] = useState(0);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  // The kind of work in use is remembered (Preferences shows it; GO goes back online as it).
  useEffect(() => { if (driver && driver.active_mode !== 'offline' && driver.active_mode !== picked) setWorkMode(driver.active_mode); }, [driver, picked, setWorkMode]);
  // Offers, active trips and GPS streaming (simulated in demo mode).
  const live = useLiveDispatch(api, !!driver && driver.active_mode !== 'offline', s);
  // Pro Taxi daily vehicle inspection: refreshed each time the tab shows (taxi drivers only).
  const [inspection, setInspection] = useState<InspectionForm | null>(null);
  const canTaxi = !!driver?.can_drive_taxi;
  useFocusEffect(useCallback(() => {
    if (canTaxi) api.inspection().then(setInspection).catch(() => setInspection(null));
  }, [api, canTaxi, driver?.active_mode]));

  // In Ottawa (TAXI_CLOSED_AREAS): tell a taxi driver in writing which rides they can still take. Information,
  // not an error; tap to close until the next time there. It stays in Options.
  const closedAreas = useTaxiClosedAreas(api);
  const inClosed = inClosedArea(live.position, closedAreas);
  const [closedSeen, setClosedSeen] = useState(false);
  useEffect(() => { if (!inClosed) setClosedSeen(false); }, [inClosed]);

  // "Can I get rides?": each condition dispatch needs, checked by the API every 30 s while online.
  const online = !!driver && driver.active_mode !== 'offline';
  // The screen stays on while online or on a trip (offers, navigation, meter), unless switched off in Preferences.
  const awake = keepAwake && (online || live.trips.length > 0 || live.toPay.length > 0);
  useEffect(() => {
    if (!awake) return;
    activateKeepAwakeAsync('driver-online').catch(() => undefined);
    return () => { deactivateKeepAwake('driver-online').catch(() => undefined); };
  }, [awake]);
  // Back from the inspection "GO" opened: go online now.
  useEffect(() => {
    if (!goOnlineAs || !driver) return;
    setGoOnlineAs(undefined);
    void choose(goOnlineAs, true);
  }, [goOnlineAs]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening Home, or the connection coming back, re-reads the profile (approval, taxi access).
  useFocusEffect(useCallback(() => { if (!api.demo) void syncDriver(); }, [api, syncDriver]));
  useEffect(() => { if (live.connected && !api.demo) void syncDriver(); }, [live.connected, api, syncDriver]);
  // Taxi just approved: GO uses it from now on; a driver already online for deliveries is told where to switch.
  const couldTaxi = useRef<boolean | undefined>(undefined);
  const [taxiUnlocked, setTaxiUnlocked] = useState(false);
  useEffect(() => {
    if (!driver) return;
    if (couldTaxi.current === false && canTaxi) {
      if (driver.active_mode === 'offline') setWorkMode(driver.can_deliver_parcel ? 'both' : 'taxi');
      else setTaxiUnlocked(true);
    }
    couldTaxi.current = canTaxi;
  }, [driver, canTaxi, setWorkMode]);
  const switching = useRef(false);
  // Connection back: tell the server about a "Go offline" it never got.
  useEffect(() => { if (live.connected && offlinePending) offline.retryNow(); }, [live.connected, offlinePending, offline]);
  // Every 30 s when ready, every 5 s while something is missing; a missing GPS position first sends a
  // fresh one. onlineAt: the first seconds after going online show "Finding your GPS position…", not a red alert.
  const [readiness, setReadiness] = useState<DriverReadiness>();
  const [recheck, setRecheck] = useState(0);
  const onlineAt = useRef(0);
  const refreshPosition = live.refreshPosition;
  useEffect(() => {
    if (!online || api.demo) { setReadiness(undefined); return; }
    let gone = false;
    let t: ReturnType<typeof setTimeout>;
    const load = async (first: boolean) => {
      if (!first) await refreshPosition().catch(() => undefined);
      const r = await api.readiness().catch(() => undefined);
      if (gone) return;
      if (r) setReadiness(r);
      // The server ended taxi mode (inspection ran out, staff change): show the mode it has.
      if (r && (!r.checks.online || !r.checks.inspection || !r.checks.approved || !r.checks.taxi_approved) && !switching.current) {
        const d = await api.getDriver().catch(() => undefined);
        if (gone) return;
        if (d && !switching.current) setDriver(d);
      }
      if (r && !r.ready && !r.checks.gps) void refreshPosition().catch(() => undefined);
      t = setTimeout(() => { void load(false); }, r && r.ready ? 30_000 : 5_000);
    };
    t = setTimeout(() => { void load(true); }, 1500);
    return () => { gone = true; clearTimeout(t); };
  }, [online, api, live.connected, inspection?.status, recheck, refreshPosition, setDriver]);

  // Today's earnings, on top of the map (opens Earnings): read again after each ride and when Home shows.
  const [today, setToday] = useState<number>();
  const bottomRef = useRef<ComponentRef<typeof View>>(null);
  const { overlap: keyboard, onLayout: keyboardLayout } = useKeyboardOverlap(bottomRef);
  const reveal = useRevealInput(keyboard);
  const tripCount = live.trips.length;
  useFocusEffect(useCallback(() => {
    api.payments.earningsReport('day').then((e) => setToday(e.total_cents)).catch(() => undefined);
  }, [api, online, tripCount, live.toRate.length, live.toPay.length])); // eslint-disable-line react-hooks/exhaustive-deps
  // An offer comes in while the driver is on another screen: back to the map, where it is answered.
  const offerId = live.offer?.trip.id;
  useEffect(() => { if (offerId) router.dismissTo('/'); }, [offerId]);

  // In-app navigation: opens by itself when a ride is accepted and when the passenger is aboard.
  const { navApp, autoNav } = useDeviceSettings();
  const [navId, setNavId] = useState<string>();
  const [navBusy, setNavBusy] = useState(false);
  const seen = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const t of live.trips) {
      // A street hail opens navigation once it has a destination (typed before or during the ride).
      const now = `${t.status}:${t.street_hail && t.dropoff_address ? 'dest' : ''}`;
      const before = seen.current[t.id];
      seen.current[t.id] = now;
      if (t.service_type === 'parcel') continue; // parcels follow the run's order, below
      // A street hail with no destination yet has nowhere to navigate to.
      if (before !== now && !t.queued && !(t.street_hail && !t.dropoff_address) && (t.status === 'matched' || t.status === 'in_progress') && navApp === 'transpo' && autoNav) setNavId(t.id);
    }
    if (navId && !live.trips.some((t) => t.id === navId)) setNavId(undefined);
  }, [live.trips, navId, navApp, autoNav]);
  // Parcels: the run's stops in order (one or several), and navigation to whichever is next.
  const run = runStops(live.trips, live.route);
  const next = run[0];
  const nextKey = next ? `${next.trip_id}:${next.kind}` : '';
  const [openStop, setOpenStop] = useState<string>();
  useEffect(() => {
    setOpenStop(undefined); // the next stop's card
    if (next && next.trip.status !== 'arrived' && navApp === 'transpo' && autoNav) setNavId(next.trip_id);
  }, [nextKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const parcels = live.trips.filter((t) => t.service_type === 'parcel');
  const openParcel = parcels.find((t) => t.id === openStop) ?? next?.trip;
  const aboard = parcels.filter((t) => t.status === 'picked_up');
  // With several parcels, only the open stop's card shows under the list.
  const cards = parcels.length > 1 && openParcel ? [...live.trips.filter((t) => t.service_type !== 'parcel'), openParcel] : live.trips;
  // "Navigation" on the trip card: the app picked in Settings (in-app by default, or if the other one can't open).
  const navigate = (t: LiveTrip) => {
    if (navApp === 'transpo') setNavId(t.id);
    else Linking.openURL(navigationUrl(navApp, headingTo(t))).catch(() => setNavId(t.id));
  };
  const navTrip = live.trips.find((t) => t.id === navId);
  // The trip's next step from the navigation screen. Deliveries: "Arrived" opens the trip card with the pickup
  // instructions, and at the drop-off the button goes to the card, where the photo is taken.
  const navStep = navTrip ? nextStep(navTrip) : null;
  const navParcelCard = navTrip?.service_type === 'parcel' && navStep !== 'arrived';
  const navAction = navTrip && navStep && !navTrip.queued ? async () => {
    if (navParcelCard) { setNavId(undefined); return; }
    setNavBusy(true);
    try { await live.advance(navTrip, navStep); if (navStep === 'completed' || navStep === 'arrived') setNavId(undefined); }
    catch (e) { setNotice(errorText(e, locale)); setNavId(undefined); }
    finally { setNavBusy(false); }
  } : undefined;
  // Full meter on the navigation screen: "Paid in cash" ends the ride with the amount taken.
  const [cashError, setCashError] = useState<string>();
  const navCash = navTrip && (driver?.accept_cash !== false || navTrip.pay_cash) && navStep === 'completed' && navTrip.service_type === 'taxi' && !navTrip.queued && !navTrip.billed_to ? async (cents: number) => {
    setNavBusy(true); setCashError(undefined);
    try { await live.advance(navTrip, 'completed', undefined, { method: 'cash', collected_cents: cents }); setNavId(undefined); }
    catch (e) { setCashError(errorText(e, locale)); }
    finally { setNavBusy(false); }
  } : undefined;

  // The map frames the offer, else the trip under way (the ride being driven, not a queued one).
  const shownTrip = openParcel ?? live.trips.find((t) => !t.queued) ?? live.trips[0];
  const focus = live.offer ? focusOf(live.offer.trip, `offer:${live.offer.trip.id}`)
    : shownTrip ? focusOf(shownTrip, `${shownTrip.id}:${shownTrip.status === 'matched' || shownTrip.status === 'arrived' ? 'a' : 'b'}`) : undefined;
  const routes = useFocusRoutes(focus, live.position);

  if (!driver) return <Screen><Text>…</Text></Screen>;

  const taxiLocked = !driver.can_drive_taxi;
  // Going online uses the kind of work picked in Preferences (or last used), else the widest one allowed.
  const allowed: DriverMode = !taxiLocked && driver.can_deliver_parcel ? 'both' : !taxiLocked ? 'taxi' : 'parcel';
  const workMode: DriverMode = picked && (picked === 'parcel' ? driver.can_deliver_parcel : !taxiLocked && (picked === 'taxi' || driver.can_deliver_parcel)) ? picked : allowed;
  const lockReason = driver.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending;

  async function choose(mode: DriverMode, inspected = false) {
    if (!driver) return;
    // Daily inspection due: it opens first, and signing it goes online.
    const openInspection = () => { setMenu(false); router.push(`/inspection?go=${mode}`); };
    if (!inspected && inspNeeded && (mode === 'taxi' || mode === 'both')) { openInspection(); return; }
    switching.current = true;
    // The switch moves at once; the server confirms (or refuses, and it moves back).
    const before = driver.active_mode;
    const wasPending = offlinePending;
    setDriver({ ...driver, active_mode: mode });
    setBusy(true); setNotice(undefined);
    try {
      if (mode === 'offline') {
        // Never back to online by itself: without an answer it stays offline here and is sent again.
        await offline.goOffline();
        if (canTaxi) api.inspection().then(setInspection).catch(() => undefined);
        return;
      }
      await offline.cancel();
      const r = await api.setMode(mode);
      setDriver({ ...driver, active_mode: r.active_mode });
      if (r.active_mode !== 'offline') {
        // The server takes positions only once it knows the driver is online: send one now and recheck.
        if (before === 'offline') onlineAt.current = Date.now();
        void live.refreshPosition().finally(() => setRecheck((n) => n + 1));
      }
      if (r.active_mode !== 'taxi' && r.active_mode !== 'both' && canTaxi) api.inspection().then(setInspection).catch(() => undefined);
    } catch (e) {
      // The API (and the database) refuse taxi for delivery-only or unverified drivers. Other refusals
      // (account not approved yet, Quebec car not verified yet) say what is missing.
      const locked = e instanceof ApiError && (e.code === 'taxi_not_permitted' || e.code === 'taxi_not_approved');
      setDriver({ ...driver, active_mode: before });
      // Still offline, and the server still hasn't heard about it: keep telling it.
      if (wasPending && mode !== 'offline') void offline.goOffline().catch(() => undefined);
      if (!inspected && needsInspection(e)) openInspection();
      else setNotice(locked ? `${s.taxiLocked}. ${lockReason}` : errorText(e, locale));
    } finally { setBusy(false); switching.current = false; }
  }

  const statusTone = driver.status === 'approved' ? colors.parcel : driver.status === 'suspended' ? colors.danger : colors.taxi;
  const modeText = driver.active_mode === 'taxi' ? s.taxi : driver.active_mode === 'parcel' ? s.parcel : s.both;
  const insp = inspection ? inspectionStatusText(inspection, s, locale) : null;
  const inspNeeded = !!inspection && inspection.status !== 'valid' && inspection.status !== 'no_vehicle' && !!insp;
  const missing = readiness ? (Object.keys(readiness.checks) as (keyof DriverReadiness['checks'])[]).filter((k) => !readiness.checks[k]) : [];
  // Just went online and only the position/connection is still on its way: that's normal for a few seconds.
  const locating = online && driver.status === 'approved' && Date.now() - onlineAt.current < 20_000
    && (readiness ? !readiness.ready && missing.every((k) => k === 'gps' || k === 'connected') : true) && onlineAt.current > 0;
  const notReady = !!readiness && !readiness.ready && driver.status === 'approved' && !locating;
  const sheetUp = !!live.offer || live.trips.length > 0 || live.toRate.length > 0 || live.toPay.length > 0;
  const headedTo = shownTrip && !live.offer ? (shownTrip.status === 'matched' || shownTrip.status === 'arrived'
    ? shownTrip.pickup_address : shownTrip.dropoff_address) : null;

  // Short warnings over the map; the full details are in Options.
  const warnings: { text: string; tone: 'info' | 'warn' | 'danger'; onPress?: () => void }[] = [];
  if (api.demo) warnings.push({ text: s.demoMode, tone: 'info' });
  if (notice) warnings.push({ text: notice, tone: 'warn', onPress: () => setNotice(undefined) });
  // Due while offline or on deliveries: GO opens it, so no banner sits on the map.
  if (inspNeeded && (inspection!.status === 'defect' || driver.active_mode === 'taxi' || driver.active_mode === 'both')) warnings.push({ text: `${insp!.text} ${inspection!.status === 'missing' ? s.insp.cta : s.insp.redo} ›`, tone: insp!.tone === 'danger' ? 'danger' : 'warn', onPress: () => router.push('/inspection') });
  if (notReady) warnings.push({ text: `${s.notReadyTitle} ${missing.map((k) => s.readiness[k]).join(', ')}`, tone: 'danger', onPress: () => setMenu(true) });
  if (taxiUnlocked && driver.active_mode === 'parcel') warnings.push({ text: `${s.taxiUnlocked} ›`, tone: 'info', onPress: () => { setTaxiUnlocked(false); setMenu(true); } });
  const closedNote = inClosed && online && driver.active_mode !== 'parcel';
  // Not over an offer or a ride: those are allowed, and the note would read as a problem with them.
  if (closedNote && !closedSeen && !sheetUp) warnings.push({ text: `${s.inClosedArea}  ✕`, tone: 'info', onPress: () => setClosedSeen(true) });
  if (locating && !(readiness?.ready)) warnings.push({ text: s.gpsLocating, tone: 'info' });
  // The live feed only accepts approved drivers: a driver still in review is not "disconnected".
  if (!api.demo && driver.status === 'approved' && !live.connected && online && !locating) warnings.push({ text: s.liveOffline, tone: 'warn' });
  if (live.notice === 'offerExpired') warnings.push({ text: `${s.rides.missedNotice} ›`, tone: 'warn', onPress: () => { live.clearNotice(); router.push('/rides?tab=missed'); } });
  else if (live.notice) warnings.push({ text: s[live.notice], tone: 'warn', onPress: live.clearNotice });
  if (live.gps === 'foreground_only' || live.gps === 'denied') warnings.push({ text: `${live.gps === 'denied' ? s.locationDenied : s.bgLocationNeeded} ${s.openSettings} ›`, tone: 'warn', onPress: () => { void Linking.openSettings(); } });
  if (pushState === 'denied' && online) warnings.push({ text: `${s.notificationsOffDriver} ${s.openSettings} ›`, tone: 'warn', onPress: () => { void Linking.openSettings(); } });
  if (driver.status !== 'approved') warnings.push({ text: `${s.status}: ${s[driver.status]}`, tone: driver.status === 'suspended' ? 'danger' : 'info', onPress: () => setMenu(true) });

  return (
    <View style={{ flex: 1, backgroundColor: '#E8EEF3' }}>
      {/* The whole screen is the map. */}
      <DriverMap position={live.position} online={online} focus={focus} routes={routes}
        topInset={insets.top + 64 + (headedTo ? 70 : 0)} bottomInset={sheetUp ? sheetH : 0} />

      {/* Top: the menu, today's earnings, and an alert only when something keeps rides away. */}
      <View style={[st.topRow, { top: insets.top + 8 }]} pointerEvents="box-none">
        <RoundButton icon="home" label={s.openMenu} night={night} onPress={() => router.navigate('/menu')} />
        <Pressable onPress={() => router.navigate('/earnings')} accessibilityRole="button" accessibilityLabel={`${s.earningsToday} ${today != null ? money(today, locale) : ''}`}
          style={[st.pill, { backgroundColor: night ? colors.ink : '#fff' }]}>
          <Text style={{ fontSize: 22, fontWeight: '900', color: night ? '#fff' : colors.ink, fontVariant: ['tabular-nums'] }}>{today != null ? money(today, locale) : '…'}</Text>
          <Ionicons name="chevron-down" size={16} color={night ? '#fff' : colors.muted} />
        </Pressable>
        {notReady || inspNeeded ? <RoundButton icon="alert" tint={night ? '#F87171' : colors.danger} night={night} label={notReady ? s.notReadyTitle : s.menuInspection} onPress={() => (notReady ? setMenu(true) : router.push('/inspection'))} />
          : <View style={{ width: 48 }} />}
      </View>

      <View style={[st.warnings, { top: insets.top + 64 }]} pointerEvents="box-none">
        {headedTo ? (
          // Where the driver is heading (pickup, then destination), big and dark like a road sign.
          <View style={st.address}>
            <Ionicons name="location" size={26} color="#fff" />
            <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800', flex: 1 }} numberOfLines={2}>{headedTo}</Text>
          </View>
        ) : null}
        {warnings.map((w, i) => w.onPress ? (
          <Pressable key={i} onPress={w.onPress} accessibilityRole="button"><Banner tone={w.tone} text={w.text} /></Pressable>
        ) : <Banner key={i} tone={w.tone} text={w.text} />)}
      </View>

      {/* Bottom: the offer, the trip, or GO / the status bar. */}
      <View ref={bottomRef} style={[st.bottom, keyboard > 0 && { paddingTop: insets.top, paddingBottom: keyboard }]} pointerEvents="box-none"
        // Typing (PIN, tip, note) lifts the sheet over the keyboard; the map behind keeps its framing.
        onLayout={(e) => { keyboardLayout(); if (!keyboard) setSheetH(Math.round(e.nativeEvent.layout.height)); }}>
        {!live.offer && !keyboard ? (
          // Over the map: safety on the left, GO in the middle, the street-hail meter on the right.
          <View style={st.floating} pointerEvents="box-none">
            <SafetyButton position={live.position} night={night} />
            {!sheetUp && !online ? (
              <Pressable onPress={() => { void choose(workMode); }} disabled={busy} accessibilityRole="button" accessibilityLabel={s.online}
                style={({ pressed }) => [st.go, { opacity: busy ? 0.6 : pressed ? 0.85 : 1 }]}>
                <Text style={{ color: '#fff', fontSize: 30, fontWeight: '900' }}>{s.goButton}</Text>
              </Pressable>
            ) : null}
            {!sheetUp && canTaxi ? <RoundButton icon="speedometer" label={s.meterTitle} night={night} size={52} onPress={() => router.navigate('/meter')} /> : <View style={{ width: 52 }} />}
          </View>
        ) : null}
        {live.offer ? (
          <View style={{ padding: 12 }}>
            <OfferCard key={live.offer.trip.id} offer={live.offer} s={s} locale={locale} onRespond={live.respond} routes={routes} position={live.position} />
          </View>
        ) : sheetUp ? (
          <ScrollView {...reveal} style={[st.sheet, { maxHeight: height * 0.62, flexShrink: 1 }]} contentContainerStyle={{ padding: 12, gap: 12 }} keyboardShouldPersistTaps="handled">
            <View style={st.grip} />
            {parcels.length > 1 ? <RunList stops={run} openId={openParcel?.id} onOpen={setOpenStop} s={s} /> : null}
            {parcels.length > 1 && openParcel && next && openParcel.id !== next.trip_id ? <Banner tone="warn" text={s.run.notNext} /> : null}
            {cards.length > 1 ? <Label>{s.activeTrips}</Label> : null}
            {cards.map((t) => <ActiveTripCard key={t.id} trip={t} aboard={aboard} acceptCash={driver.accept_cash !== false} api={api} s={s} locale={locale} onAdvance={live.advance} onCancel={live.cancel} onNavigate={() => navigate(t)} />)}
            {/* Street hail just ended: QR code to pay by card / Apple Pay / Google Pay, or cash. */}
            {live.toPay.map((t) => (
              <Card key={`pay-${t.id}`}><StreetHailPay trip={t} api={api} s={s} locale={locale} onDone={() => live.paid(t.id)} /></Card>
            ))}
            {/* After drop-off: rate the customer (1-5 stars, optional comment for staff), or skip. */}
            {live.toRate.map((t) => (
              <Card key={`rate-${t.id}`}>
                <RatingPrompt api={api} s={s} locale={locale} tripId={t.id}
                  prompt={t.service_type === 'taxi' ? s.rateRiderPrompt : s.rateSenderPrompt} commentLabel={s.rateRiderComment}
                  onDone={() => setTimeout(() => live.rated(t.id), 1500)} onSkip={() => live.rated(t.id)} />
              </Card>
            ))}
          </ScrollView>
        ) : (
          <View style={[st.bar, { paddingBottom: 14 + (driver.status === 'approved' ? insets.bottom : 0) }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <RoundButton icon="options" label={s.driverOptions} onPress={() => setMenu(true)} flat />
              {/* Online: tap to show "Go offline", so it is never pressed by accident. */}
              <Pressable style={{ flex: 1, alignItems: 'center' }} disabled={!online} onPress={() => setActions(!actions)} accessibilityRole="button"
                accessibilityHint={online ? s.showActions : undefined} accessibilityState={{ expanded: online && actions }}>
                <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{online ? s.findingRides : s.homeOffline}</Text>
                {online ? (
                  <>
                    <Text style={{ color: colors.muted }}>{s.online} · {modeText}</Text>
                    <SearchLine />
                  </>
                ) : offlinePending && !busy ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.offlinePending}</Text> : null}
              </Pressable>
              <RoundButton icon="list" label={s.rides.title} onPress={() => router.push('/rides')} flat />
            </View>
            {online && actions ? <Button variant="danger" title={s.goOfflineButton} disabled={busy} onPress={() => { setActions(false); void choose('offline'); }} /> : null}
          </View>
        )}
      </View>

      {/* Options: status, online switch, kind of work, inspection, "can I get rides?". */}
      <Modal visible={menu} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setMenu(false)}>
        <Screen>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontSize: 22, fontWeight: '800' }}>{s.driverOptions}</Text>
            <RoundButton icon="close" label={s.closeLabel} onPress={() => setMenu(false)} flat />
          </View>
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: statusTone }} />
              <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.status}: {s[driver.status]}</Text>
            </View>
            <Pressable onPress={() => { void choose(online ? 'offline' : workMode); }} disabled={busy} accessibilityRole="switch"
              accessibilityState={{ checked: online, busy }} accessibilityLabel={online ? s.online : s.offline}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: 14,
                backgroundColor: online ? colors.parcel : colors.line }}>
              <Text style={{ fontSize: 22, fontWeight: '800', color: online ? '#fff' : colors.ink }}>{online ? s.online : s.offline}</Text>
              <Switch value={online} onValueChange={(on) => { void choose(on ? workMode : 'offline'); }} disabled={busy}
                trackColor={{ true: '#065F46', false: colors.muted }} />
            </Pressable>
            {online ? (
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.muted, fontWeight: '600' }}>{s.workType}</Text>
                <Segmented<DriverMode>
                  value={driver.active_mode}
                  onChange={choose}
                  onLockedPress={() => setNotice(`${s.taxiLocked}. ${lockReason}`)}
                  options={[
                    { value: 'parcel', label: s.parcel, accent: colors.parcel, locked: !driver.can_deliver_parcel },
                    { value: 'taxi', label: s.taxi, accent: colors.taxi, locked: taxiLocked },
                    { value: 'both', label: s.both, locked: taxiLocked || !driver.can_deliver_parcel },
                  ]}
                />
              </View>
            ) : null}
          </Card>
          {notice ? <Banner tone="warn" text={notice} /> : null}
          {closedNote ? <Banner tone="info" text={s.inClosedArea} /> : null}
          {inspection && insp ? (
            <Card>
              <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.insp.homeTitle}</Text>
              <Banner tone={insp.tone} text={insp.text} />
              {inspNeeded ? <Button title={inspection.status === 'missing' ? s.insp.cta : s.insp.redo} onPress={() => { setMenu(false); router.push('/inspection'); }} /> : null}
            </Card>
          ) : null}
          {readiness && driver.status === 'approved' ? (
            <Card>
              <Text style={{ fontSize: 16, fontWeight: '700', color: readiness.ready ? colors.parcel : colors.danger }}>
                {readiness.ready ? `✓ ${s.readyTitle}` : s.notReadyTitle}
              </Text>
              {locating && !readiness.ready ? <Text style={{ fontSize: 15 }}>{s.gpsLocating}</Text> : null}
              {!readiness.ready && !locating ? (Object.keys(readiness.checks) as (keyof DriverReadiness['checks'])[]).filter((k) => !readiness.checks[k]).map((k) => (
                <Text key={k} style={{ fontSize: 15 }}>✗ {s.readiness[k]}</Text>
              )) : null}
            </Card>
          ) : null}
          <Button variant="secondary" title={s.prefsTitle} onPress={() => { setMenu(false); router.push('/preferences'); }} />
          <Button variant="secondary" title={s.closeLabel} onPress={() => setMenu(false)} />
        </Screen>
      </Modal>

      {/* An offer during a trip shows over the map: navigation steps aside, and comes back once it is answered. */}
      <Modal visible={!!navTrip && !live.offer} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setNavId(undefined)}>
        {navTrip ? (
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.brand }} edges={['top']}>
            <NavigationView trip={navTrip} position={live.position} api={api} s={s} locale={locale}
              actionLabel={navAction ? (navParcelCard ? s.handover.openDropoff : stepLabel(navTrip, s)) : undefined} onAction={navAction ? () => { void navAction(); } : undefined} actionBusy={navBusy}
              onCash={navCash ? (c) => { void navCash(c); } : undefined} cashError={cashError}
              onClose={() => setNavId(undefined)} />
          </SafeAreaView>
        ) : null}
      </Modal>
    </View>
  );
}

type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** Round button floating over the map (dark on the night map), or flat in the bar. */
function RoundButton({ icon, label, onPress, tint, flat = false, night = false, size = 48 }: { icon: IconName; label: string; onPress: () => void; tint?: string; flat?: boolean; night?: boolean; size?: number }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: night ? colors.ink : '#fff', alignItems: 'center', justifyContent: 'center' }, flat ? null : st.shadow]}>
      <Ionicons name={icon} size={24} color={tint ?? (night ? '#fff' : colors.ink)} />
    </Pressable>
  );
}

/** A short blue line sliding back and forth: looking for rides. */
function SearchLine() {
  const x = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const step = (toValue: number) => Animated.timing(x, { toValue, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([step(1), step(0)]));
    loop.start();
    return () => loop.stop();
  }, [x]);
  return (
    <View style={{ width: 160, height: 3, borderRadius: 2, backgroundColor: colors.line, overflow: 'hidden', marginTop: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={{ width: 60, height: 3, borderRadius: 2, backgroundColor: '#1D4ED8', transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 100] }) }] }} />
    </View>
  );
}

const st = StyleSheet.create({
  shadow: { shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 5 },
  topRow: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, height: 48, borderRadius: 24,
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 5 },
  warnings: { position: 'absolute', left: 12, right: 12, gap: 6 },
  address: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.ink, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '100%' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20,
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: -2 }, elevation: 12 },
  grip: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.line },
  go: { width: 104, height: 104, borderRadius: 52, backgroundColor: '#1D4ED8', alignItems: 'center', justifyContent: 'center',
    borderWidth: 4, borderColor: '#fff', shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 8 },
  floating: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingHorizontal: 12, paddingBottom: 14 },
  bar: { gap: 12, backgroundColor: '#fff', paddingHorizontal: 12, paddingTop: 14,
    borderTopLeftRadius: 20, borderTopRightRadius: 20, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 8, shadowOffset: { width: 0, height: -2 }, elevation: 10 },
});
