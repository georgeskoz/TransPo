import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Linking, Pressable, Text, View } from 'react-native';
import { Banner, Button, Card, Label, RatingPrompt, Screen, Segmented, colors } from '@transpo/ui';
import { ApiError, errorText, type DriverMode, type InspectionForm } from '@transpo/client';
import { inspectionStatusText } from '@/src/inspection-status';
import { useDriver } from '@/src/driver-context';
import { useLiveDispatch } from '@/src/use-live-dispatch';
import { ActiveTripCard, OfferCard } from '@/src/live-cards';

export default function HomeScreen() {
  const { s, api, driver, setDriver, locale, pushState } = useDriver();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Offers, active trips and GPS streaming (simulated in demo mode).
  const live = useLiveDispatch(api, !!driver && driver.active_mode !== 'offline', s);
  // Pro Taxi daily vehicle inspection: refreshed each time the tab shows (taxi drivers only).
  const [inspection, setInspection] = useState<InspectionForm | null>(null);
  const canTaxi = !!driver?.can_drive_taxi;
  useFocusEffect(useCallback(() => {
    if (canTaxi) api.inspection().then(setInspection).catch(() => setInspection(null));
  }, [api, canTaxi, driver?.active_mode]));

  if (!driver) return <Screen><Text>…</Text></Screen>;

  const taxiLocked = !driver.can_drive_taxi;
  const lockReason = driver.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending;

  async function choose(mode: DriverMode) {
    if (!driver) return;
    setBusy(true); setNotice(undefined);
    try {
      const r = await api.setMode(mode);
      setDriver({ ...driver, active_mode: r.active_mode });
      if (r.active_mode !== 'taxi' && r.active_mode !== 'both' && canTaxi) api.inspection().then(setInspection).catch(() => undefined);
    } catch (e) {
      // The API (and the database) refuse taxi for delivery-only or unverified drivers. Other refusals
      // (account not approved yet, Quebec car not verified yet) say what is missing.
      const locked = e instanceof ApiError && (e.code === 'taxi_not_permitted' || e.code === 'taxi_not_approved');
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
        <Segmented<DriverMode>
          value={driver.active_mode}
          onChange={choose}
          onLockedPress={() => setNotice(`${s.taxiLocked}. ${lockReason}`)}
          options={[
            { value: 'offline', label: s.offline, accent: colors.muted },
            { value: 'parcel', label: s.parcel, accent: colors.parcel, locked: !driver.can_deliver_parcel },
            { value: 'taxi', label: s.taxi, accent: colors.taxi, locked: taxiLocked },
            { value: 'both', label: s.both, locked: taxiLocked || !driver.can_deliver_parcel },
          ]}
        />
        {busy ? <Text style={{ color: colors.muted }}>…</Text> : null}
      </Card>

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
      {live.trips.map((t) => <ActiveTripCard key={t.id} trip={t} api={api} s={s} locale={locale} onAdvance={live.advance} onCancel={live.cancel} />)}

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
