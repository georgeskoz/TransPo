import { useEffect, useState } from 'react';
import { Image, Keyboard, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as ImagePicker from 'expo-image-picker';
import { Banner, Button, CancelReasonPicker, Field, RatingBadge, Row, colors } from '@transpo/ui';
import { haversineM, type LatLng, type RoutePreview } from '@transpo/geo';
import { ApiError, driverCancelEndsTrip, driverReasonsFor, errorText, km, money, nextStep, petText, type DriverCancelReason, type DropoffPayment, type Locale, type LiveTrip, type Strings, type TransPoClient } from '@transpo/client';
import { TaxiMeter } from './taxi-meter';
import { routeChangeText, useNextStop, useRouteChange } from './navigation';
import { BoxCheck, LabelCheck, LabelCode } from './run-list';
import type { LiveOffer } from './use-live-dispatch';

/**
 * A ride offer, shown over the map (which frames the pickup and the drop-off). Earnings first,
 * then the two legs (to the pickup, then the trip) with time and distance, the rider's note,
 * how the ride is paid, and a big Accept button that empties as the offer runs out.
 */
export function OfferCard({ offer, s, locale, onRespond, routes, position }: {
  offer: LiveOffer; s: Strings; locale: Locale; onRespond: (accept: boolean) => void;
  routes?: { approach?: RoutePreview; trip?: RoutePreview }; position?: LatLng;
}) {
  const [left, setLeft] = useState(() => Math.max(0, (offer.expires_at - Date.now()) / 1000));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, (offer.expires_at - Date.now()) / 1000)), 250);
    return () => clearInterval(t);
  }, [offer.expires_at]);
  const trip = offer.trip;
  const taxi = trip.service_type === 'taxi';
  const total = Math.max(1, offer.timeout_sec || 40);
  const toPickupM = routes?.approach?.distance_m ?? (position ? haversineM(position, trip.pickup) : null);
  const approach = `${Math.max(1, Math.round(offer.eta_sec / 60))} ${s.minutes}${toPickupM != null ? ` (${km(toPickupM, locale)})` : ''}`;
  const ride = routes?.trip ? `${Math.max(1, Math.round(routes.trip.duration_s / 60))} ${s.minutes} (${km(routes.trip.distance_m, locale)})` : null;
  const pay = trip.billed_to ? `${s.billedTo} ${trip.billed_to.name}` : trip.pay_cash ? s.cashOffer : taxi ? s.payCardOrCash : s.paidInApp;
  return (
    <View style={sheet.card}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ gap: 6 }}>
          <View style={[sheet.badge, { backgroundColor: taxi ? colors.ink : colors.parcel }]}>
            <Ionicons name={taxi ? 'person' : 'cube'} size={14} color={taxi ? colors.taxi : '#fff'} />
            <Text style={{ color: '#fff', fontWeight: '800' }}>{taxi ? s.taxi : s.parcel}{trip.parcel?.is_express ? ' · Express' : ''}</Text>
          </View>
          {trip.payout_cents != null ? (
            <View>
              <Text style={{ fontSize: 38, fontWeight: '900', color: colors.ink }}>{money(trip.payout_cents, locale)}</Text>
              {taxi ? <Text style={{ color: colors.muted }}>{s.earnings} · {s.estimate.toLowerCase()}</Text> : null}
            </View>
          ) : null}
        </View>
        <Pressable onPress={() => onRespond(false)} accessibilityRole="button" accessibilityLabel={s.declineOffer}
          style={{ width: 48, height: 48, borderRadius: 12, backgroundColor: colors.line, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="close" size={26} color={colors.ink} />
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {trip.rider_rating ? <Chip icon="star" text={trip.rider_rating.average != null ? trip.rider_rating.average.toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { minimumFractionDigits: 1 }) : s.ratingNew} /> : null}
        {trip.passengers ? <Chip icon="people" text={s.passengerCount(trip.passengers)} /> : null}
        {trip.has_pet ? <Chip icon="paw" text={petText(trip, s)} /> : null}
        {trip.extra_cargo ? <Chip icon="briefcase" text={s.optionCargo} /> : null}
        {trip.group ? <Chip icon="car" text={s.groupTaxi(trip.group.seq, trip.group.size)} /> : null}
        {trip.dispatch_charge_cents ? <Chip icon="add-circle" text={`${s.outOfCityCharge} + ${money(trip.dispatch_charge_cents, locale)}`} /> : null}
      </View>
      {offer.batched ? <Banner tone="info" text={s.run.onTheWay} /> : null}
      {offer.chained ? <Banner tone="info" text={s.chainedOffer} /> : null}

      <View style={sheet.divider} />
      {/* The two legs: the drive to the pickup, then the trip itself. */}
      <Leg dot="circle" title={approach} text={trip.pickup_address ?? fmt(trip.pickup)} line />
      {trip.stops?.map((x, i) => <Leg key={i} dot="stop" label={String(i + 1)} title={s.stopN(i + 1)} text={x.address ?? fmt(x)} line />)}
      <Leg dot="square" title={ride ?? s.to} text={trip.dropoff_address ?? fmt(trip.dropoff)} />

      {trip.rider_note ? <Notes label={s.riderNote} text={trip.rider_note} /> : null}
      {trip.parcel ? <ParcelBadges p={trip.parcel} s={s} /> : null}
      {trip.parcel?.pickup_instructions ? <Notes label={s.pickupNotes} text={trip.parcel.pickup_instructions} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Ionicons name={trip.billed_to ? 'business' : trip.pay_cash ? 'cash' : 'card'} size={18} color={colors.muted} />
        <Text style={{ color: colors.muted, flex: 1 }}>{s.paymentMethod}: {pay}</Text>
      </View>

      {/* Accept: the darker part shrinks as the time to answer runs out. */}
      <Pressable onPress={() => onRespond(true)} accessibilityRole="button" accessibilityLabel={`${s.accept}, ${Math.ceil(left)} s`}
        style={{ height: 60, borderRadius: 14, overflow: 'hidden', backgroundColor: '#3B82F6', justifyContent: 'center' }}>
        <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.min(100, (left / total) * 100)}%`, backgroundColor: '#1D4ED8' }} />
        <Text style={{ color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' }}>{s.accept} · {Math.ceil(left)}s</Text>
      </Pressable>
    </View>
  );
}

function Chip({ icon, text }: { icon: React.ComponentProps<typeof Ionicons>['name']; text: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#F1F5F9', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 }}>
      <Ionicons name={icon} size={14} color={colors.ink} />
      <Text style={{ fontWeight: '700', color: colors.ink, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/** One leg of the route: a dot (pickup), a numbered stop or a square (drop-off), joined by a line. */
function Leg({ dot, label, title, text, line }: { dot: 'circle' | 'square' | 'stop'; label?: string; title: string; text: string; line?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <View style={{ width: 16, alignItems: 'center' }}>
        <View style={{ marginTop: 5, width: dot === 'stop' ? 16 : 10, height: dot === 'stop' ? 16 : 10, borderRadius: dot === 'square' ? 1 : 8,
          borderWidth: dot === 'stop' ? 0 : 2, borderColor: colors.ink, backgroundColor: dot === 'stop' ? '#475569' : '#fff', alignItems: 'center', justifyContent: 'center' }}>
          {label ? <Text style={{ color: '#fff', fontSize: 10, fontWeight: '800' }}>{label}</Text> : null}
        </View>
        {line ? <View style={{ flex: 1, width: 2, backgroundColor: colors.ink, marginTop: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: line ? 10 : 0 }}>
        <Text style={{ fontSize: 16, fontWeight: '800', color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 15, color: colors.ink }} numberOfLines={2}>{text}</Text>
      </View>
    </View>
  );
}

const sheet = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 20, padding: 16, gap: 10, borderWidth: 2, borderColor: '#3B82F6',
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 10 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  divider: { height: 1, backgroundColor: colors.line },
});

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
      {p.boxes && p.boxes > 1 ? `${s.label.count(p.boxes)} · ` : ''}{size}{p.heavy ? ` · ${s.heavy}` : ''}{p.is_express ? ' · Express' : ''} · {proof}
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

export function ActiveTripCard({ trip, s, locale, api, onAdvance, onCancel, onNavigate, acceptCash = true, aboard = [] }: {
  trip: LiveTrip; s: Strings; locale: Locale; api: TransPoClient;
  /** Every parcel in the car, this one included: with several, the box's code is checked at the drop-off. */
  aboard?: LiveTrip[];
  /** Preferences: false = the driver doesn't take cash, so no "Paid in cash" at drop-off. */
  acceptCash?: boolean;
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
  // Parcels: a photo at the pickup (in front of the sender) and at every drop-off.
  const collecting = !taxi && step === 'picked_up';
  const photoNeeded = (collecting || delivering) && !trip.queued;
  // Photo or PIN: no PIN at all is fine, but a half-typed one is never dropped silently.
  const pinOk = pin.length === 4 || (rule !== 'pin' && !pin);
  const hasProof = !!photo && (!delivering || pinOk);
  // Label codes: on every box at the pickup; the right box at the drop-off when others are in the car.
  const code = trip.parcel?.label_code;
  const others = aboard.filter((t) => t.parcel?.label_code);
  const checkBox = delivering && !!code && others.length > 1;
  const [labelSeen, setLabelSeen] = useState(false);
  const [boxOk, setBoxOk] = useState(false);
  const labelDone = collecting && code ? labelSeen : !checkBox || boxOk;
  const hail = !!trip.street_hail;
  // Taxi under way: the meter panel (meter, Pause / Navigate / Destination, end of ride) comes first.
  const taxiLive = taxi && trip.status === 'in_progress';
  // Street hail: ending the ride shows the QR code to pay by card, Apple Pay or Google Pay ("Paid in cash" stays below).
  const label = step === 'completed' ? (hail ? `💳 ${s.payByCard}` : taxi ? s.stepCompleteTaxi : s.stepDeliver) : step ? s[STEP_LABEL[step]] : '';
  const beforePickup = trip.status === 'matched' || trip.status === 'arrived';
  // No-show clock: starts at "Arrived" (5 min by default); the No-show button turns on when it ends.
  const noShowLeft = useSecondsLeft(trip.status === 'arrived' ? trip.no_show_at : undefined);
  const noShowReady = trip.status === 'arrived' && (noShowLeft == null || noShowLeft === 0);
  // After pickup: the next stop (until the driver marks it done in navigation), then the destination.
  const nextStop = useNextStop(trip);
  const routeChange = useRouteChange(trip);
  const stop = !beforePickup && nextStop.index != null ? trip.stops![nextStop.index]! : null;
  const headedTo = beforePickup ? trip.pickup : stop ?? trip.dropoff;

  // The number pad has no "Done" key: the 4th digit closes it, so the photo and deliver buttons show again.
  const typePin = (v: string) => {
    const digits = v.replace(/\D/g, '').slice(0, 4);
    setPin(digits);
    if (digits.length === 4) Keyboard.dismiss();
  };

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
      const proof = photoNeeded ? { photo_key: photo?.key, ...(pinAllowed && pin.length === 4 ? { pin } : {}) } : undefined;
      await onAdvance(trip, step, proof);
      setPin(''); setPhoto(undefined);
    } catch (e) { setError(explain(e)); }
    finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ fontSize: 22, fontWeight: '800', textAlign: 'center' }}>{collecting ? s.handover.pickupTitle : delivering ? s.handover.dropoffTitle : trip.status === 'arrived' ? s.waitingRider : trip.status === 'matched' ? s.navToPickup : s.tripStatus[trip.status]}</Text>
      {trip.status === 'arrived' && noShowLeft != null && noShowLeft > 0 && trip.arrived_at && trip.no_show_at ? (
        // Waiting for the rider: the no-show clock, as a bar that fills up.
        <WaitBar left={noShowLeft} total={Math.max(1, (new Date(trip.no_show_at).getTime() - new Date(trip.arrived_at).getTime()) / 1000)} label={s.noShowIn} />
      ) : null}
      {hail ? <Banner tone="info" text={`🙋 ${s.streetHail}`} /> : null}
      {collecting ? <Steps items={s.handover.pickupSteps} /> : null}
      {delivering ? <Steps items={[s.handover.compare, rule === 'pin' ? s.handover.askPin : rule === 'photo' ? s.handover.leave : s.handover.askPinOr, s.handover.dropoffPhotoStep]} /> : null}
      {code && !collecting ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <LabelCode code={code} size={delivering ? 28 : 18} />
          <Text style={{ flex: 1, fontSize: 16, fontWeight: '700' }}>{delivering ? s.run.take(trip.parcel?.boxes ?? 1) : s.label.count(trip.parcel?.boxes ?? 1)}</Text>
        </View>
      ) : null}
      {checkBox ? <BoxCheck trip={trip} aboard={others} onResult={setBoxOk} s={s} /> : null}
      {delivering ? <PickupPhoto tripId={trip.id} api={api} s={s} /> : null}
      {taxiLive ? (
        <TaxiMeter trip={trip} api={api} s={s} locale={locale}
          onNavigate={onNavigate && !trip.queued && !(hail && !trip.dropoff_address) ? onNavigate : undefined}
          stop={stop ? { label: `${s.stopN(nextStop.index! + 1)} · ${stop.address ?? fmt(stop)}`, onDone: nextStop.done } : undefined}
          actionLabel={step && !trip.queued ? label : undefined} onAction={step && !trip.queued ? () => { void go(); } : undefined} actionBusy={busy}
          onCash={(acceptCash || trip.pay_cash) && step === 'completed' && !trip.queued && !trip.billed_to ? (c) => { void paidCash(c); } : undefined}
          tipHint={trip.pay_cash ? s.cashFromRider : !hail && !trip.billed_to ? s.tipInAppHint : undefined} error={error} />
      ) : null}
      <Row label={s.pickupAt} value={trip.pickup_address ?? fmt(trip.pickup)} />
      {trip.stops?.map((x, i) => <Row key={i} label={s.stopN(i + 1)} value={x.address ?? fmt(x)} />)}
      <Row label={s.to} value={trip.dropoff_address ?? (hail ? s.noDestination : fmt(trip.dropoff))} />
      {routeChange ? <Banner tone="warn" text={routeChangeText(routeChange, s)} /> : null}
      {trip.parcel ? <ParcelBadges p={trip.parcel} s={s} /> : null}
      {trip.passengers ? <Row strong label={s.passengers} value={s.passengerCount(trip.passengers)} /> : null}
      {trip.has_pet || trip.extra_cargo ? <Row strong label={s.rideOptions} value={[trip.has_pet && petText(trip, s), trip.extra_cargo && s.optionCargo].filter(Boolean).join(' · ')} /> : null}
      {trip.group ? <Row label={s.groupTaxi(trip.group.seq, trip.group.size)} value="" /> : null}
      {trip.passenger_contact ? <PassengerContact c={trip.passenger_contact} s={s} label={s.passengerLabel} /> : null}
      {trip.billed_to ? <Banner tone="info" text={`${s.billedTo} ${trip.billed_to.name}. ${s.billedToHint}`} /> : null}
      {trip.pay_cash && !taxiLive ? <Banner tone="info" text={`💵 ${s.cashFromRider}`} /> : null}
      {trip.parcel ? <StopDetails trip={trip} s={s} /> : null}
      {trip.parcel?.recipient_name && !(trip.status === 'picked_up' && trip.parcel.contact) ? <Row label={s.recipient} value={trip.parcel.recipient_name} /> : null}
      {trip.parcel?.weight_kg ? <Row label={s.handover.weight} value={`${trip.parcel.weight_kg.toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA')} kg`} /> : null}
      {trip.parcel?.contents ? <Row strong label={s.handover.contents} value={trip.parcel.contents} /> : null}
      {collecting ? (trip.parcel?.sender_confirmed_at ? <Banner tone="info" text={`✓ ${s.handover.senderConfirmed}`} /> : <Banner tone="warn" text={s.handover.senderNotYet} />) : null}
      {trip.rider_rating && beforePickup ? <RatingBadge label={s.riderRating} rating={trip.rider_rating} s={s} locale={locale} /> : null}
      {/* Show the instructions for the stop the courier is heading to. */}
      {trip.rider_note ? <Notes label={s.riderNote} text={trip.rider_note} /> : null}
      {beforePickup ? <Notes label={s.pickupNotes} text={trip.parcel?.pickup_instructions} /> : null}
      {!beforePickup ? <Notes label={s.dropoffNotes} text={trip.parcel?.dropoff_instructions ?? trip.parcel?.instructions} /> : null}
      {trip.payout_cents != null ? <Row label={taxi ? `${s.earnings} (${s.estimate.toLowerCase()})` : s.earnings} value={money(trip.payout_cents, locale)} /> : null}
      {taxi && !taxiLive ? <TaxiMeter trip={trip} api={api} s={s} locale={locale} /> : null}
      {taxiLive ? null : stop ? <Text style={{ color: colors.muted }}>→ {s.stopN(nextStop.index! + 1)} · {stop.address ?? fmt(stop)}</Text>
        : !(beforePickup ? trip.pickup_address : trip.dropoff_address) && !hail ? <Text style={{ color: colors.muted }}>→ {fmt(headedTo)}</Text> : null}
      {stop && !taxiLive ? <Button variant="secondary" title={s.stopDone} onPress={nextStop.done} /> : null}
      {!taxiLive && onNavigate && !trip.queued && !(hail && !trip.dropoff_address) ? <Button variant="secondary" title={`🧭 ${s.startNavigation}`} onPress={onNavigate} /> : null}
      {pinAllowed ? <Field label={s.deliveryPin} hint={pin && !pinOk && rule === 'pin_or_photo' ? s.pinPartial : [s.pinIs(code), rule === 'pin_or_photo' ? s.proofEitherHint : null].filter(Boolean).join(' ')} value={pin} onChangeText={typePin} keyboardType="number-pad" maxLength={4} /> : null}
      {collecting && code ? <LabelCheck trip={trip} checked={labelSeen} onChange={setLabelSeen} s={s} /> : null}
      {photoNeeded ? (
        <View style={{ gap: 8 }}>
          {photo ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Image source={{ uri: photo.uri }} style={{ width: 72, height: 54, borderRadius: 6, backgroundColor: colors.line }} accessibilityIgnoresInvertColors />
              <Text style={{ color: colors.parcel, fontWeight: '700' }}>✓ {s.doorPhotoReady}</Text>
            </View>
          ) : null}
          <Button variant={photo ? 'secondary' : 'primary'} title={photo ? s.retakeDoorPhoto : s.takeDoorPhoto} onPress={takePhoto} disabled={busy} />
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
          {error && !taxiLive ? <Banner tone="danger" text={error} /> : null}
          {trip.dispatch_charge_cents ? <Row label={s.outOfCityCharge} value={`+ ${money(trip.dispatch_charge_cents, locale)}`} /> : null}
          {trip.queued ? <Banner tone="info" text={s.queuedTrip} /> : null}
          {step && !trip.queued && !taxiLive ? <Button title={label} onPress={go} loading={busy} disabled={(photoNeeded && !hasProof) || !labelDone} /> : null}
          {trip.status === 'arrived' && noShowLeft != null && noShowLeft > 0 ? (
            <View style={{ gap: 4 }}>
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
    </View>
  );
}

/** What to do here, in order. */
function Steps({ items }: { items: string[] }) {
  return (
    <View style={{ backgroundColor: colors.bg, borderRadius: 12, padding: 12, gap: 8 }}>
      {items.map((text, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontWeight: '800' }}>{i + 1}</Text>
          </View>
          <Text style={{ flex: 1, fontSize: 16, color: colors.ink }}>{text}</Text>
        </View>
      ))}
    </View>
  );
}

/** At the drop-off: the photo taken at the pickup, to check it is the right package. */
function PickupPhoto({ tripId, api, s }: { tripId: string; api: TransPoClient; s: Strings }) {
  const [url, setUrl] = useState<string | null>();
  useEffect(() => { api.deliveryProof(tripId).then((p) => setUrl(p.pickup_photo_url)).catch(() => undefined); }, [api, tripId]);
  if (!url) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.muted }}>{s.handover.pickupPhoto}</Text>
      <Image source={{ uri: url }} style={{ width: '100%', height: 180, borderRadius: 12, backgroundColor: colors.line }} resizeMode="cover" accessibilityLabel={s.handover.pickupPhoto} />
    </View>
  );
}

/** Waiting at the pickup: time left before No-show is allowed, as a dark bar that fills up. */
function WaitBar({ left, total, label }: { left: number; total: number; label: string }) {
  const done = Math.min(1, Math.max(0, 1 - left / total));
  return (
    <View style={{ backgroundColor: colors.ink, borderRadius: 14, padding: 14, gap: 10 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700' }}>{label}</Text>
        <Text style={{ color: '#fff', fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{mmss(left)}</Text>
      </View>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: '#475569', overflow: 'hidden' }}>
        <View style={{ width: `${done * 100}%`, height: 5, backgroundColor: '#3B82F6' }} />
      </View>
    </View>
  );
}

const fmt = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;

/** Parcel: the kind of place, the unit and where to meet at the stop the courier is heading to, and who to call there. */
function StopDetails({ trip, s }: { trip: LiveTrip; s: Strings }) {
  const p = trip.parcel!;
  const collecting = trip.status === 'matched' || trip.status === 'arrived';
  const d = collecting ? p.pickup_details : p.dropoff_details;
  const where = d ? [d.place && s.send.places[d.place], d.unit, d.spot && s.send.spots[d.spot]].filter(Boolean).join(' · ') : '';
  const title = collecting ? s.send.pickup : s.send.dropoff;
  return (
    <>
      {where ? <Row strong label={title} value={where} /> : null}
      {p.contact ? <PassengerContact c={p.contact} s={s} label={collecting ? s.handover.contactPickup : s.recipient} /> : null}
    </>
  );
}

/** Who to meet, with Call and Text: a taxi passenger someone else ordered for, or the contact at a parcel stop. */
function PassengerContact({ c, s, label }: { c: { name: string | null; phone: string | null }; s: Strings; label: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Row strong label={label} value={c.name ?? '—'} />
      {c.phone ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Button variant="secondary" title={s.callPassenger} onPress={() => Linking.openURL(`tel:${c.phone}`)} /></View>
          <View style={{ flex: 1 }}><Button variant="secondary" title={s.textPassenger} onPress={() => Linking.openURL(`sms:${c.phone}`)} /></View>
        </View>
      ) : null}
    </View>
  );
}
