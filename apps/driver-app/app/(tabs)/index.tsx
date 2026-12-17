import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Linking, Modal, Pressable, Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Label, RatingPrompt, Screen, Segmented, colors } from '@transpo/ui';
import { ApiError, errorText, nextStep, type DriverMode, type DriverReadiness, type InspectionForm } from '@transpo/client';
import { inspectionStatusText } from '@/src/inspection-status';
import { useDriver } from '@/src/driver-context';
import { useLiveDispatch } from '@/src/use-live-dispatch';
import { ActiveTripCard, OfferCard, stepLabel } from '@/src/live-cards';
import { NavigationView } from '@/src/navigation';
import { HomeMap } from '@/src/home-map';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function HomeScreen() {
  const { s, api, driver, setDriver, locale, pushState } = useDriver();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const lastWork = useRef<DriverMode | undefined>(undefined);
  useEffect(() => { if (driver && driver.active_mode !== 'offline') lastWork.current = driver.active_mode; }, [driver]);
  // Offers, active trips and GPS streaming (simulated in demo mode).
  const live = useLiveDispatch(api, !!driver && driver.active_mode !== 'offline', s);
  // Pro Taxi daily vehicle inspection: refreshed each time the tab shows (taxi drivers only).
  const [inspection, setInspection] = useState<InspectionForm | null>(null);
  const canTaxi = !!driver?.can_drive_taxi;
  useFocusEffect(useCallback(() => {
    if (canTaxi) api.inspection().then(setInspection).catch(() => setInspection(null));
  }, [api, canTaxi, driver?.active_mode]));

  // "Can I get rides?": each condition dispatch needs, checked by the API every 30 s while online.
  const online = !!driver && driver.active_mode !== 'offline';
  const [readiness, setReadiness] = useState<DriverReadiness>();
  useEffect(() => {
    if (!online || api.demo) { setReadiness(undefined); return; }
    let gone = false;
    const load = () => api.readiness().then((r) => { if (!gone) setReadiness(r); }).catch(() => undefined);
    const first = setTimeout(load, 3000); // after the first GPS fix
    const t = setInterval(load, 30_000);
    return () => { gone = true; clearTimeout(first); clearInterval(t); };
  }, [online, api, live.connected, inspection?.status]);

  // In-app navigation: opens by itself when a ride is accepted and when the passenger is aboard.
  const [navId, setNavId] = useState<string>();
  const [navBusy, setNavBusy] = useState(false);
  const seen = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const t of live.trips) {
      const before = seen.current[t.id];
      seen.current[t.id] = t.status;
      if (before !== t.status && !t.queued && (t.status === 'matched' || t.status === 'in_progress' || t.status === 'picked_up')) setNavId(t.id);
    }
    if (navId && !live.trips.some((t) => t.id === navId)) setNavId(undefined);
  }, [live.trips, navId]);
  const navTrip = live.trips.find((t) => t.id === navId);
  // The trip's next step from the navigation screen (taxis; deliveries need their proof on the card).
  const navStep = navTrip ? nextStep(navTrip) : null;
  const navAction = navTrip && navStep && navTrip.service_type === 'taxi' && !navTrip.queued ? async () => {
    setNavBusy(true);
    try { await live.advance(navTrip, navStep); if (navStep === 'completed' || navStep === 'arrived') setNavId(undefined); }
    catch (e) { setNotice(errorText(e, locale)); setNavId(undefined); }
    finally { setNavBusy(false); }
  } : undefined;
  // Full meter on the navigation screen: "Paid in cash" ends the ride with the amount taken.
  const [cashError, setCashError] = useState<string>();
  const navCash = navTrip && navStep === 'completed' && navTrip.service_type === 'taxi' && !navTrip.queued && !navTrip.billed_to ? async (cents: number) => {
    setNavBusy(true); setCashError(undefined);
    try { await live.advance(navTrip, 'completed', undefined, { method: 'cash', collected_cents: cents }); setNavId(undefined); }
    catch (e) { setCashError(errorText(e, locale)); }
    finally { setNavBusy(false); }
  } : undefined;

  if (!driver) return <Screen><Text>…</Text></Screen>;

  const taxiLocked = !driver.can_drive_taxi;
  // Going online resumes the last kind of work (or the widest one allowed).
  const allowed: DriverMode = !taxiLocked && driver.can_deliver_parcel ? 'both' : !taxiLocked ? 'taxi' : 'parcel';
  const workMode: DriverMode = lastWork.current ?? allowed;
  const lockReason = driver.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending;

  async function choose(mode: DriverMode) {
    if (!driver) return;
    // The switch moves at once; the server confirms (or refuses, and it moves back).
    const before = driver.active_mode;
    setDriver({ ...driver, active_mode: mode });
    setBusy(true); setNotice(undefined);
    try {
      const r = await api.setMode(mode);
      setDriver({ ...driver, active_mode: r.active_mode });
      if (r.active_mode !== 'taxi' && r.active_mode !== 'both' && canTaxi) api.inspection().then(setInspection).catch(() => undefined);
    } catch (e) {
      // The API (and the database) refuse taxi for delivery-only or unverified drivers. Other refusals
      // (account not approved yet, Quebec car not verified yet) say what is missing.
      const locked = e instanceof ApiError && (e.code === 'taxi_not_permitted' || e.code === 'taxi_not_approved');
      setDriver({ ...driver, active_mode: before });
      setNotice(locked ? `${s.taxiLocked}. ${lockReason}` : errorText(e, locale));
    } finally { setBusy(false); }
  }

  const statusTone = driver.status === 'approved' ? colors.parcel : driver.status === 'suspended' ? colors.danger : colors.taxi;

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: statusTone }} />
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.status}: {s[driver.status]}</Text>
        </View>
        {/* Online / Offline: one big switch. The kind of work is chosen below, only while online. */}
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

      {/* Where the car is: the area around the driver (follows the GPS while online). */}
      <HomeMap position={live.position} online={online} />

      {notice ? <Banner tone="warn" text={notice} /> : null}

      {inspection && inspectionStatusText(inspection, s, locale) ? (
        <Card>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.insp.homeTitle}</Text>
          <Banner tone={inspectionStatusText(inspection, s, locale)!.tone} text={inspectionStatusText(inspection, s, locale)!.text} />
          {inspection.status !== 'valid' && inspection.status !== 'no_vehicle' ? (
            <Button title={inspection.status === 'missing' ? s.insp.cta : s.insp.redo} onPress={() => router.push('/inspection')} />
          ) : null}
        </Card>
      ) : null}

      {readiness && driver.status === 'approved' ? (
        <Card>
          <Text style={{ fontSize: 16, fontWeight: '700', color: readiness.ready ? colors.parcel : colors.danger }}>
            {readiness.ready ? `✓ ${s.readyTitle}` : s.notReadyTitle}
          </Text>
          {!readiness.ready ? (Object.keys(readiness.checks) as (keyof DriverReadiness['checks'])[]).filter((k) => !readiness.checks[k]).map((k) => (
            <Text key={k} style={{ fontSize: 15 }}>✗ {s.readiness[k]}</Text>
          )) : null}
        </Card>
      ) : null}

      {/* The live feed only accepts approved drivers: a driver still in review is not "disconnected". */}
      {!api.demo && driver.status === 'approved' && !live.connected ? <Banner tone="warn" text={s.liveOffline} /> : null}
      {live.notice ? <Banner tone="warn" text={s[live.notice]} /> : null}
      {live.gps === 'foreground_only' || live.gps === 'denied' ? (
        <Pressable onPress={() => { void Linking.openSettings(); }} accessibilityRole="button">
          <Banner tone="warn" text={`${live.gps === 'denied' ? s.locationDenied : s.bgLocationNeeded} ${s.openSettings} ›`} />
        </Pressable>
      ) : null}
      {pushState === 'denied' && driver.active_mode !== 'offline' ? (
        <Pressable onPress={() => { void Linking.openSettings(); }} accessibilityRole="button">
          <Banner tone="warn" text={`${s.notificationsOffDriver} ${s.openSettings} ›`} />
        </Pressable>
      ) : null}
      {live.offer ? <OfferCard key={live.offer.trip.id} offer={live.offer} s={s} locale={locale} onRespond={live.respond} /> : null}

      {live.trips.length ? <Label>{s.activeTrips}</Label> : null}
      {live.trips.map((t) => <ActiveTripCard key={t.id} trip={t} api={api} s={s} locale={locale} onAdvance={live.advance} onCancel={live.cancel} onNavigate={() => setNavId(t.id)} />)}

      <Modal visible={!!navTrip} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setNavId(undefined)}>
        {navTrip ? (
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.brand }} edges={['top']}>
            <NavigationView trip={navTrip} position={live.position} api={api} s={s} locale={locale}
              actionLabel={navAction ? stepLabel(navTrip, s) : undefined} onAction={navAction ? () => { void navAction(); } : undefined} actionBusy={navBusy}
              onCash={navCash ? (c) => { void navCash(c); } : undefined} cashError={cashError}
              onClose={() => setNavId(undefined)} />
          </SafeAreaView>
        ) : null}
      </Modal>

      {/* After drop-off: rate the customer (1-5 stars, optional comment for staff), or skip. */}
      {live.toRate.map((t) => (
        <Card key={`rate-${t.id}`}>
          <RatingPrompt api={api} s={s} locale={locale} tripId={t.id}
            prompt={t.service_type === 'taxi' ? s.rateRiderPrompt : s.rateSenderPrompt} commentLabel={s.rateRiderComment}
            onDone={() => setTimeout(() => live.rated(t.id), 1500)} onSkip={() => live.rated(t.id)} />
        </Card>
      ))}
    </Screen>
  );
}
