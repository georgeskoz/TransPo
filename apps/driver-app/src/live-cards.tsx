import { useEffect, useState } from 'react';
import { Image, Linking, Platform, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Banner, Button, CancelReasonPicker, Card, Field, RatingBadge, Row, colors } from '@transpo/ui';
import { ApiError, driverCancelEndsTrip, driverReasonsFor, errorText, money, nextStep, type DriverCancelReason, type DropoffPayment, type Locale, type LiveTrip, type Strings, type TransPoClient } from '@transpo/client';
import { TaxiMeter } from './taxi-meter';
import { useDestinationChanged, useNextStop } from './navigation';
import type { LiveOffer } from './use-live-dispatch';

export function OfferCard({ offer, s, locale, onRespond }: { offer: LiveOffer; s: Strings; locale: Locale; onRespond: (accept: boolean) => void }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.round((offer.expires_at - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.round((offer.expires_at - Date.now()) / 1000))), 250);
    return () => clearInterval(t);
  }, [offer.expires_at]);
  const taxi = offer.trip.service_type === 'taxi';
  return (
    <Card style={{ borderColor: taxi ? colors.taxi : colors.parcel, borderWidth: 2 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 20, fontWeight: '800' }}>{taxi ? `🚕 ${s.taxi}` : `📦 ${s.parcel}`}</Text>
        <Text style={{ fontSize: 20, fontWeight: '800', color: left <= 5 ? colors.danger : colors.ink }}>{left}s</Text>
      </View>
      {offer.chained ? <Banner tone="info" text={s.chainedOffer} /> : null}
      <Row label={s.from} value={offer.trip.pickup_address ?? fmt(offer.trip.pickup)} />
      {offer.trip.stops?.map((x, i) => <Row key={i} label={s.stopN(i + 1)} value={x.address ?? fmt(x)} />)}
      <Row label={s.to} value={offer.trip.dropoff_address ?? fmt(offer.trip.dropoff)} />
      <Row label={s.etaMinutes} value={`${Math.max(1, Math.round(offer.eta_sec / 60))} ${s.minutes}`} />
      {offer.trip.passengers ? <Row strong label={s.passengers} value={s.passengerCount(offer.trip.passengers)} /> : null}
      {offer.trip.group ? <Row label={s.groupTaxi(offer.trip.group.seq, offer.trip.group.size)} value="" /> : null}
      {offer.trip.billed_to ? <Row strong label={s.billedTo} value={offer.trip.billed_to.name} /> : null}
      {offer.trip.rider_rating ? <RatingBadge label={s.riderRating} rating={offer.trip.rider_rating} s={s} locale={locale} /> : null}
      {offer.trip.parcel ? <ParcelBadges p={offer.trip.parcel} s={s} /> : null}
      {offer.trip.payout_cents != null ? <Row strong label={taxi ? `${s.earnings} (${s.estimate.toLowerCase()})` : s.earnings} value={money(offer.trip.payout_cents, locale)} /> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 2 }}><Button variant="secondary" title={s.decline} onPress={() => onRespond(false)} /></View>
        <View style={{ flex: 3 }}><Button title={s.accept} onPress={() => onRespond(true)} /></View>
      </View>
    </Card>
  );
}

/** Seconds left until an ISO time, ticking every second (0 once it has passed; null without a time). */
function useSecondsLeft(iso: string | undefined): number | null {
  const left = () => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000)) : null);
  const [v, setV] = useState(left);
  useEffect(() => {
    setV(left());
    if (!iso) return;
    const t = setInterval(() => setV(left()), 1000);
    return () => clearInterval(t);
  }, [iso]);
  return v;
}
const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

const STEP_LABEL = { arrived: 'stepArrived', in_progress: 'stepStartTaxi', picked_up: 'stepPickedUp' } as const;

function ParcelBadges({ p, s }: { p: NonNullable<LiveTrip['parcel']>; s: Strings }) {
  const size = { small: s.small, medium: s.medium, large: s.large }[p.size];
  const proof = p.proof_required === 'photo' ? s.proofPhoto : p.proof_required === 'pin_or_photo' ? s.proofEither : s.proofPin;
  return (
    <Text style={{ color: colors.muted }}>
      {size}{p.heavy ? ` · ${s.heavy}` : ''}{p.is_express ? ' · Express' : ''} · {proof}
    </Text>
  );
}

function Notes({ label, text }: { label: string; text?: string | null }) {
  if (!text) return null;
  return (
    <View style={{ backgroundColor: colors.warnSoft, borderRadius: 10, padding: 8 }}>
      <Text style={{ fontWeight: '700' }}>{label}</Text>
      <Text>{text}</Text>
    </View>
  );
}

/** The label of the driver's next step on a trip ("Arrived", "Start trip", "Complete trip"...). */
export function stepLabel(trip: LiveTrip, s: Strings): string {
  const step = nextStep(trip);
  const taxi = trip.service_type === 'taxi';
  return step === 'completed' ? (taxi ? s.stepCompleteTaxi : s.stepDeliver) : step ? s[STEP_LABEL[step]] : '';
}

export function ActiveTripCard({ trip, s, locale, api, onAdvance, onCancel, onNavigate }: {
  trip: LiveTrip; s: Strings; locale: Locale; api: TransPoClient;
  /** Open in-app turn-by-turn navigation to the pickup (or the destination). */
  onNavigate?: () => void;
  onAdvance: (t: LiveTrip, status: 'arrived' | 'in_progress' | 'picked_up' | 'completed', proof?: { pin?: string; photo_key?: string }, payment?: DropoffPayment) => Promise<void>;
  onCancel: (t: LiveTrip, reason: DriverCancelReason, note?: string) => Promise<void>;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [pin, setPin] = useState('');
  const [photo, setPhoto] = useState<{ key: string; uri: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const step = nextStep(trip);
  const taxi = trip.service_type === 'taxi';
  const delivering = !taxi && step === 'completed';
  const rule = trip.parcel?.proof_required ?? 'pin';
  const pinAllowed = delivering && rule !== 'photo';
  const photoAllowed = delivering && rule !== 'pin';
  const hasProof = (pinAllowed && pin.length === 4) || (photoAllowed && !!photo);
  const label = step === 'completed' ? (taxi ? s.stepCompleteTaxi : s.stepDeliver) : step ? s[STEP_LABEL[step]] : '';
  const beforePickup = trip.status === 'matched' || trip.status === 'arrived';
  // No-show clock: starts at "Arrived" (5 min by default); the No-show button turns on when it ends.
  const noShowLeft = useSecondsLeft(trip.status === 'arrived' ? trip.no_show_at : undefined);
  const noShowReady = trip.status === 'arrived' && (noShowLeft == null || noShowLeft === 0);
  // After pickup: the next stop (until the driver marks it done in navigation), then the destination.
  const nextStop = useNextStop(trip);
  const destChanged = useDestinationChanged(trip);
  const stop = !beforePickup && nextStop.index != null ? trip.stops![nextStop.index]! : null;
  const headedTo = beforePickup ? trip.pickup : stop ?? trip.dropoff;

  const explain = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : (e as Error).message;
    return (s.proofErrors as Record<string, string>)[code] ?? errorText(e, locale);
  };

  async function takePhoto() {
    setError(undefined);
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) { setError(s.cameraDenied); return; }
    }
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6, exif: false });
    const a = r.canceled ? undefined : r.assets[0];
    if (!a) return;
    setBusy(true);
    try {
      const { storage_key } = await api.uploadProofPhoto(trip.id, { uri: a.uri, content_type: a.mimeType ?? 'image/jpeg' });
      setPhoto({ key: storage_key, uri: a.uri });
    } catch (e) { setError(explain(e)); } finally { setBusy(false); }
  }

  async function cancel(reason: DriverCancelReason, note?: string) {
    setBusy(true); setError(undefined);
    try { await onCancel(trip, reason, note); } catch (e) { setError(explain(e)); setBusy(false); }
  }

  // Taxi at the destination: paid in cash ends the trip with the amount the driver took.
  async function paidCash(cents: number) {
    setBusy(true); setError(undefined);
    try { await onAdvance(trip, 'completed', undefined, { method: 'cash', collected_cents: cents }); }
    catch (e) { setError(explain(e)); }
    finally { setBusy(false); }
  }

  async function go() {
    if (!step) return;
    setBusy(true); setError(undefined);
    try {
      // A PIN wins when both are given: it proves the recipient was there.
      const proof = delivering ? (pinAllowed && pin.length === 4 ? { pin } : { photo_key: photo?.key }) : undefined;
      await onAdvance(trip, step, proof);
      setPin(''); setPhoto(undefined);
    } catch (e) { setError(explain(e)); }
    finally { setBusy(false); }
  }

  return (
    <Card style={{ borderColor: taxi ? colors.taxi : colors.parcel, borderWidth: 2 }}>
      <Text style={{ fontSize: 18, fontWeight: '800' }}>{taxi ? '🚕' : '📦'} {s.tripStatus[trip.status]}</Text>
      <Row label={s.pickupAt} value={trip.pickup_address ?? fmt(trip.pickup)} />
      {trip.stops?.map((x, i) => <Row key={i} label={s.stopN(i + 1)} value={x.address ?? fmt(x)} />)}
      <Row label={s.to} value={trip.dropoff_address ?? fmt(trip.dropoff)} />
      {destChanged ? <Banner tone="warn" text={s.destinationChanged} /> : null}
      {trip.parcel ? <ParcelBadges p={trip.parcel} s={s} /> : null}
      {trip.passengers ? <Row strong label={s.passengers} value={s.passengerCount(trip.passengers)} /> : null}
      {trip.group ? <Row label={s.groupTaxi(trip.group.seq, trip.group.size)} value="" /> : null}
      {trip.passenger_contact ? <PassengerContact c={trip.passenger_contact} s={s} /> : null}
      {trip.billed_to ? <Banner tone="info" text={`${s.billedTo} ${trip.billed_to.name}. ${s.billedToHint}`} /> : null}
      {trip.parcel?.recipient_name ? <Row label={s.recipient} value={trip.parcel.recipient_name} /> : null}
      {trip.rider_rating && beforePickup ? <RatingBadge label={s.riderRating} rating={trip.rider_rating} s={s} locale={locale} /> : null}
      {/* Show the instructions for the stop the courier is heading to. */}
      {beforePickup ? <Notes label={s.pickupNotes} text={trip.parcel?.pickup_instructions} /> : null}
      {!beforePickup ? <Notes label={s.dropoffNotes} text={trip.parcel?.dropoff_instructions ?? trip.parcel?.instructions} /> : null}
      {trip.payout_cents != null ? <Row label={taxi ? `${s.earnings} (${s.estimate.toLowerCase()})` : s.earnings} value={money(trip.payout_cents, locale)} /> : null}
      {taxi ? <TaxiMeter trip={trip} api={api} s={s} locale={locale}
        onCash={step === 'completed' && !trip.queued && !trip.billed_to ? (c) => { void paidCash(c); } : undefined} cashBusy={busy} /> : null}
      <Text style={{ color: colors.muted }}>→ {stop ? `${s.stopN(nextStop.index! + 1)} · ${stop.address ?? fmt(stop)}` : fmt(headedTo)}</Text>
      {stop ? <Button variant="secondary" title={s.stopDone} onPress={nextStop.done} /> : null}
      {onNavigate && !trip.queued ? <Button variant="secondary" title={`🧭 ${s.startNavigation}`} onPress={onNavigate} /> : null}
      {pinAllowed ? <Field label={s.deliveryPin} hint={rule === 'pin_or_photo' ? s.proofEitherHint : undefined} value={pin} onChangeText={setPin} keyboardType="number-pad" maxLength={4} /> : null}
      {photoAllowed ? (
        <View style={{ gap: 8 }}>
          {photo ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Image source={{ uri: photo.uri }} style={{ width: 72, height: 54, borderRadius: 6, backgroundColor: colors.line }} accessibilityIgnoresInvertColors />
              <Text style={{ color: colors.parcel, fontWeight: '700' }}>✓ {s.doorPhotoReady}</Text>
            </View>
          ) : null}
          <Button variant={photo ? 'secondary' : rule === 'photo' ? 'primary' : 'secondary'} title={photo ? s.retakeDoorPhoto : s.takeDoorPhoto} onPress={takePhoto} disabled={busy} />
        </View>
      ) : null}
      {beforePickup && cancelling ? (
        // Before pickup the driver can drop the trip, with a reason. No-show only once arrived.
        <CancelReasonPicker
          title={s.driverCancelWhy}
          reasons={driverReasonsFor(trip.status, noShowReady).map((code) => ({ code, label: s.cancelReasons.driver[code] }))}
          hint={(code) => (code ? (driverCancelEndsTrip(code) ? s.driverCancelEnds : s.driverCancelRedispatch) : undefined)}
          noteLabel={s.cancelNote} noteOptionalLabel={s.cancelNoteOptional} confirmLabel={s.driverCancel} keepLabel={s.keepTrip}
          pickReasonText={s.cancelPickReason} noteNeededText={s.cancelNoteNeeded}
          busy={busy} error={error}
          onConfirm={(code, note) => { void cancel(code, note); }}
          onKeep={() => { setCancelling(false); setError(undefined); }}
        />
      ) : (
        <>
          {error ? <Banner tone="danger" text={error} /> : null}
          {trip.dispatch_charge_cents ? <Row label={s.outOfCityCharge} value={`+ ${money(trip.dispatch_charge_cents, locale)}`} /> : null}
          {trip.queued ? <Banner tone="info" text={s.queuedTrip} /> : null}
          {step && !trip.queued ? <Button title={label} onPress={go} loading={busy} disabled={delivering && !hasProof} /> : null}
          {trip.status === 'arrived' && noShowLeft != null && noShowLeft > 0 ? (
            <View style={{ gap: 4 }}>
              <Text style={{ fontWeight: '700' }}>{s.noShowIn} {mmss(noShowLeft)}</Text>
              <Text style={{ color: colors.muted }}>{s.noShowHint}</Text>
            </View>
          ) : null}
          {trip.status === 'arrived' && noShowReady && trip.no_show_at ? (
            <Button variant="secondary" title={s.noShowNow} onPress={() => { void cancel('rider_no_show'); }} disabled={busy} />
          ) : null}
          {trip.status === 'arrived' && taxi ? <Text style={{ color: colors.muted }}>{s.tooManyHint}</Text> : null}
          {beforePickup ? <Button variant="secondary" title={s.driverCancel} onPress={() => { setError(undefined); setCancelling(true); }} disabled={busy} /> : null}
        </>
      )}
    </Card>
  );
}

const fmt = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;

/** Taxi ordered for someone else: who to pick up, with Call and Text (the person who ordered isn't riding). */
function PassengerContact({ c, s }: { c: NonNullable<LiveTrip['passenger_contact']>; s: Strings }) {
  return (
    <View style={{ gap: 6 }}>
      <Row strong label={s.passengerLabel} value={c.name ?? '—'} />
      {c.phone ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Button variant="secondary" title={s.callPassenger} onPress={() => Linking.openURL(`tel:${c.phone}`)} /></View>
          <View style={{ flex: 1 }}><Button variant="secondary" title={s.textPassenger} onPress={() => Linking.openURL(`sms:${c.phone}`)} /></View>
        </View>
      ) : null}
    </View>
  );
}
