import { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { Banner, Button, CancelReasonPicker, Card, PersonPhoto, RatingBadge, ReportProblem, colors } from '@transpo/ui';
import { driverNumber, errorText, km, money, petText, riderReasonsFor, toPlace, type RiderCancelReason } from '@transpo/client';
import { routeThrough, type LatLng } from '@transpo/geo';
import { useApp } from './app-context';
import { fareRange } from './components';
import { MapPreview } from './map';
import { TipPrompt } from './tip';
import { RatePrompt } from './rate';
import { TripReceipt } from './receipt';
import { WhenSheet, whenText } from './when-picker';
import { AddressField } from './trip-planner';
import { ParcelConfirmations, ParcelHandover } from './parcel-handover';

const CANCELLABLE = ['requested', 'matched', 'arrived'];
const ON_THE_ROAD = ['matched', 'arrived', 'in_progress', 'picked_up'];

/**
 * Live status of one trip: searching, driver on the way (live on the map, with ETA, name, car and
 * plate), arrived, aboard (meter), then the end of the ride (final fare, receipt, tip, rating).
 * After "No driver available" or a cancel, the rider can request again or change the trip.
 */
export function TripTracker({ id, onRequestAgain, onChangeTrip }: {
  id: string;
  /** Same trip, new request (after no driver / a cancel). */
  onRequestAgain?: () => Promise<void> | void;
  /** Back to the addresses, to change pickup or destination. */
  onChangeTrip?: () => void;
}) {
  const { s, api, geo, live, liveConnected, trips, cancelTrip, newDriver, reschedule, changeDestination, addStop, loadTrail, pushState, locale, brand, dismissTrip } = useApp();
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  /** "Add a stop" or "Change destination" open, and what was last done: two different things for the rider and the driver. */
  const [editing, setEditing] = useState<'stop' | 'destination'>();
  const [changed, setChanged] = useState<{ kind: 'stop' | 'destination'; label: string }>();
  const trip = live[id];
  const status = trip?.status ?? trips.find((x) => x.id === id)?.status ?? 'requested';
  const onTheRoad = ON_THE_ROAD.includes(status);
  // The trip's road route (pickup, stops, drop-off), drawn on the live map like on the booking screen.
  const [path, setPath] = useState<LatLng[]>();
  const routeKey = trip && onTheRoad ? [trip.pickup, ...(trip.stops ?? []), trip.dropoff].map((p) => `${p.lat},${p.lng}`).join('|') : '';
  useEffect(() => {
    if (!routeKey || !trip) return;
    const ctl = new AbortController();
    routeThrough(geo, [trip.pickup, ...(trip.stops ?? []), trip.dropoff], { signal: ctl.signal })
      .then((r) => setPath(r.path)).catch(() => undefined);
    return () => ctl.abort();
  }, [routeKey, geo]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened mid-trip (or after a reconnect): draw where the driver has already been.
  useEffect(() => { if (onTheRoad && !api.demo) loadTrail(id).catch(() => undefined); }, [id, onTheRoad, api.demo, loadTrail]);
  const tone = status === 'unfulfilled' || status === 'cancelled' ? colors.danger : status === 'completed' ? colors.parcel : colors.brand;

  // Cancelling asks why first (driver late, low rating, already left, ...). No fee.
  async function cancel(reason: RiderCancelReason, note?: string) {
    setBusy(true); setError(undefined);
    try { await cancelTrip(id, reason, note); setAsking(false); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  const canCancel = CANCELLABLE.includes(status);
  const late = status === 'matched' ? trip?.delay : undefined;
  // Booked for later and not dispatched yet: show the time, let the rider change it.
  const booked = status === 'requested' && trip?.booked && trip.scheduled_for ? trip : undefined;
  async function saveTime(at: Date) {
    setMoving(false); setBusy(true); setError(undefined);
    try { await reschedule(id, at.toISOString()); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  // Taxi: the rider adds a stop (the destination stays) or picks a new destination, before or during the ride; the driver's navigation reroutes.
  const canChangeRoute = trip?.service_type === 'taxi' && ['requested', 'matched', 'arrived', 'in_progress'].includes(status) && !booked;
  const canAddStop = canChangeRoute && (trip?.stops?.length ?? 0) < (brand.max_stops ?? 3);
  async function pickPlace(kind: 'stop' | 'destination', g: { lat: number; lng: number; label: string; address?: string }) {
    const p = toPlace(g);
    if (!p) { setError(s.outsideArea); return; }
    setBusy(true); setError(undefined);
    try {
      await (kind === 'stop' ? addStop : changeDestination)(id, p);
      setChanged({ kind, label: p.label }); setEditing(undefined);
    }
    catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  async function another() {
    setBusy(true); setError(undefined);
    try { await newDriver(id); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  // After "Arrived": how long the driver still waits before they may end the trip as a no-show.
  const [now, setNow] = useState(() => Date.now());
  const waitIso = status === 'arrived' ? trip?.no_show_at : undefined;
  useEffect(() => {
    if (!waitIso) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waitIso]);
  const waitLeft = waitIso ? Math.max(0, Math.ceil((new Date(waitIso).getTime() - now) / 1000)) : 0;
  async function again() {
    if (!onRequestAgain) return;
    setBusy(true); setError(undefined);
    try { await onRequestAgain(); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  const ended = status === 'unfulfilled' || status === 'cancelled';
  const etaMin = trip?.eta_sec != null ? Math.max(1, Math.round(trip.eta_sec / 60)) : null;
  const car = trip?.driver?.vehicle;
  const driverReason = status === 'cancelled' && trip?.cancelled_by === 'driver' ? trip.cancel_reason : undefined;
  const cancelledText = driverReason === 'too_many_passengers' ? s.cancelledTooMany : driverReason === 'items_dont_fit' ? s.cancelledItems
    : driverReason === 'rider_no_show' ? s.cancelledNoShow : s.cancelledByDriver;

  return (
    <Card style={{ borderColor: tone, borderWidth: 2 }}>
      {trip && onTheRoad ? (
        // The car moving on the map in real time, framed on where it is heading (pickup, then destination).
        <MapPreview pickup={trip.pickup} dropoff={trip.dropoff} stops={trip.stops} path={path} driver={trip.driver_location} heading={trip.driver_heading} trail={trip.driver_trail}
          height={300} follow={trip.driver_location ? (status === 'in_progress' || status === 'picked_up' ? trip.dropoff : trip.pickup) : undefined} />
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: tone }} />
        <Text style={{ fontSize: 18, fontWeight: '800', flex: 1 }}>{status === 'completed' ? (trip?.service_type === 'parcel' ? s.handover.dropoffDone : s.rideComplete) : booked ? s.bookedFor(whenText(booked.scheduled_for!, locale)) : s.tripStatus[status]}</Text>
        {etaMin != null && (status === 'matched' || status === 'in_progress' || status === 'picked_up') ? (
          <Text style={{ fontSize: 22, fontWeight: '800', color: colors.brand }} accessibilityLabel={`${status === 'matched' ? s.etaMinutes : s.atDestinationIn} ${etaMin} ${s.minutes}`}>{etaMin} {s.minutes}</Text>
        ) : null}
      </View>
      {trip?.group || trip?.passenger_contact?.name ? (
        // Several taxis in one order, or a taxi ordered for someone else: which one this is.
        <Text style={{ color: colors.muted, fontWeight: '600' }}>
          {[trip.group ? s.taxiOf(trip.group.seq, trip.group.size) : null, trip.passenger_contact?.name ? s.rideFor(trip.passenger_contact.name) : null].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      {etaMin != null && (status === 'in_progress' || status === 'picked_up') ? <Text style={{ color: colors.muted }}>{s.atDestinationIn} {etaMin} {s.minutes}</Text> : null}
      {trip?.parcel && (status === 'matched' || status === 'picked_up') ? (
        // Shared run: why the courier may be driving elsewhere, and that the minutes are no promise.
        <Text style={{ color: colors.muted }}>{trip.stops_before ? `${s.timing.stopsBefore(trip.stops_before)} ` : ''}{s.timing.estimate}</Text>
      ) : null}
      {trip?.parcel && (status === 'matched' || status === 'arrived') ? <ParcelHandover trip={trip} /> : null}
      {trip?.parcel && (status === 'picked_up' || status === 'completed') ? <ParcelConfirmations key={status} tripId={id} /> : null}
      {trip?.driver_id && ON_THE_ROAD.includes(status) ? (
        // Who is coming: photo, name, driver ID (the roof-light number), car and plate.
        <View style={{ backgroundColor: colors.bg, borderRadius: 12, padding: 12, gap: 4 }}>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.yourDriverIs}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <PersonPhoto uri={api.mediaUrl(trip.driver?.photo_url)} name={trip.driver?.name ?? trip.driver?.first_name} size={84} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 20, fontWeight: '800' }}>{trip.driver?.name ?? trip.driver?.first_name ?? ''}</Text>
              {trip.driver_number != null ? <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.driverId} #{driverNumber(trip.driver_number)}</Text> : null}
              {trip.service_type === 'taxi' ? <Text style={{ color: colors.muted }}>{brand.name}</Text> : null}
            </View>
          </View>
          {car ? <Text style={{ fontSize: 15 }}>{[car.colour, car.make, car.model].filter(Boolean).join(' ')}</Text> : null}
          {car ? (
            <View style={{ alignSelf: 'flex-start', borderWidth: 2, borderColor: colors.ink, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 2 }} accessibilityLabel={`${s.vehiclePlate} ${car.plate}`}>
              <Text style={{ fontSize: 20, fontWeight: '900', letterSpacing: 2 }}>{car.plate}</Text>
            </View>
          ) : null}
          {trip.driver_rating ? <RatingBadge label={s.driverRating} rating={trip.driver_rating} s={s} locale={locale} /> : null}
        </View>
      ) : null}
      {status === 'cancelled' && trip?.cancelled_by === 'driver' ? <Text style={{ color: colors.muted }}>{cancelledText}</Text> : null}
      {booked ? (
        <View style={{ gap: 8 }}>
          {booked.arrive_by ? <Text>{s.arriveByLine(whenText(booked.arrive_by, locale))}</Text> : null}
          <Text style={{ color: colors.muted }}>{s.bookedNote}</Text>
          <Button variant="secondary" title={s.changeTime} loading={busy} onPress={() => { setError(undefined); setMoving(true); }} />
          <WhenSheet visible={moving} value={new Date(booked.scheduled_for!)} doneTitle={s.saveTime} onDone={saveTime} onClose={() => setMoving(false)} s={s} locale={locale} />
        </View>
      ) : null}
      {trip?.stops?.length && ON_THE_ROAD.includes(status) ? (
        <Text style={{ color: colors.muted }}>{s.stopsLabel} · {trip.stops.map((x, i) => `${i + 1}. ${x.address ?? `${x.lat.toFixed(4)}, ${x.lng.toFixed(4)}`}`).join('  ')}</Text>
      ) : null}
      {trip?.passengers && CANCELLABLE.includes(status) ? <Text style={{ color: colors.muted }}>{s.passengers} · {trip.passengers}</Text> : null}
      {(trip?.has_pet || trip?.extra_cargo) && CANCELLABLE.includes(status) ? <Text style={{ color: colors.muted }}>{s.rideOptions} · {[trip.has_pet && petText(trip, s), trip.extra_cargo && s.optionCargo].filter(Boolean).join(' · ')}</Text> : null}
      {waitLeft > 0 ? (
        <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.riderWaitUntil} · {Math.floor(waitLeft / 60)}:{String(waitLeft % 60).padStart(2, '0')}</Text>
      ) : null}
      {late && !asking ? (
        // Late driver (12 / 15 min by default): another driver or a free cancel.
        <View style={{ gap: 8 }}>
          <Banner tone={late.level === 2 ? 'danger' : 'warn'} text={`${late.level === 2 ? s.driverVeryLate : s.driverLate} ${s.driverLateChoice}`} />
          <Button title={s.newDriver} onPress={another} loading={busy} />
          <Button variant="secondary" title={s.cancelNoCharge} onPress={() => { void cancel('driver_late'); }} disabled={busy} />
        </View>
      ) : null}
      {status === 'matched' && trip?.queued ? <Text style={{ color: colors.muted }}>{s.driverFinishingTrip}</Text> : null}
      {trip?.dispatch_charge_cents && ON_THE_ROAD.includes(status) ? <Text style={{ color: colors.muted }}>{s.outOfCityCharge} · {money(trip.dispatch_charge_cents, locale)}</Text> : null}
      {status === 'unfulfilled' ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: 15 }}>{s.noDriverReason[trip?.unfulfilled_reason ?? 'no_drivers_nearby']}</Text>
          <Text style={{ color: colors.muted }}>{s.noCharge}</Text>
        </View>
      ) : null}
      {status === 'in_progress' && trip?.service_type === 'taxi' ? (
        // The driver's running meter (what will be charged), or the estimate until the first reading arrives.
        trip.meter ? (
          <View style={{ backgroundColor: colors.ink, borderRadius: 12, padding: 12, alignItems: 'center' }} accessibilityLabel={`${s.meterRunning} ${money(trip.meter.fare_cents, locale)}`}>
            <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{trip.meter.paused ? `⏸ ${s.meterPaused}` : s.meterRunning}</Text>
            <Text style={{ color: colors.taxi, fontSize: 32, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(trip.meter.fare_cents, locale)}</Text>
            <Text style={{ color: '#CBD5E1' }}>{km(trip.meter.distance_m, locale)} · {s.waitingTime} {Math.floor(trip.meter.wait_seconds / 60)} min</Text>
          </View>
        ) : <Text style={{ color: colors.muted }}>{s.meterRunning}</Text>
      ) : null}
      {trip?.service_type === 'taxi' && [...CANCELLABLE, 'in_progress'].includes(status) ? (
        // Same range as before booking, never a single amount: the meter sets the fare.
        <View>
          <Text style={{ color: colors.muted }}>{s.estimatedFare}</Text>
          <Text style={{ fontSize: 22, fontWeight: '800' }}>{fareRange(trip.estimate_cents ?? trip.total_cents, locale)}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{s.fareDependsNote}</Text>
        </View>
      ) : null}
      {status === 'in_progress' && trip?.driver_id ? <ReportProblem api={api} s={s} locale={locale} role="rider" tripId={id} /> : null}
      {canChangeRoute && trip ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: colors.muted }}>{s.to} · {trip.dropoff_address ?? `${trip.dropoff.lat.toFixed(4)}, ${trip.dropoff.lng.toFixed(4)}`}</Text>
          {changed ? <Banner text={`${changed.kind === 'stop' ? s.stopAddedDone : s.destinationChangedDone} · ${changed.label}`} /> : null}
          {editing ? (
            <>
              <AddressField key={editing} label={editing === 'stop' ? s.addStop : s.newDestination} near={trip.dropoff} active onFocus={() => undefined}
                onPick={(g) => pickPlace(editing, g)} onError={setError} />
              {editing === 'stop' ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.stopAddedHint} {s.stopsMeterNote}</Text> : null}
              <Button variant="secondary" title={editing === 'stop' ? s.cancelAddStop : s.keepDestination} onPress={() => { setEditing(undefined); setError(undefined); }} disabled={busy} />
            </>
          ) : (
            <>
              {canAddStop ? <Button variant="secondary" title={s.addStop} onPress={() => { setChanged(undefined); setEditing('stop'); }} /> : null}
              <Button variant="secondary" title={s.changeDestination} onPress={() => { setChanged(undefined); setEditing('destination'); }} />
            </>
          )}
        </View>
      ) : null}
      {status === 'completed' && trip ? (
        // End of the ride: the final amount (the meter for taxis), the receipt (fees, taxes, payment),
        // a tip only when paid in the app (card, Apple Pay, Google Pay), and the rating.
        <View style={{ gap: 10 }}>
          <View style={{ alignItems: 'center' }}>
            <Text style={{ color: colors.muted }}>{s.finalFare}</Text>
            <Text style={{ fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(trip.final_cents ?? trip.meter?.fare_cents ?? trip.total_cents, locale)}</Text>
            {trip.driver?.first_name || trip.driver_number != null ? (
              <Text style={{ color: colors.muted }}>{trip.driver?.first_name ?? ''}{trip.driver_number != null && trip.service_type === 'taxi' ? ` · ${brand.name} #${driverNumber(trip.driver_number)}` : ''}</Text>
            ) : null}
          </View>
          {api.demo ? (
            trip.tip_allowed ? <TipPrompt tripId={id} fareCents={trip.final_cents ?? trip.meter?.fare_cents ?? trip.total_cents} /> : null
          ) : <TripReceipt tripId={id} auto />}
          {!api.demo && trip.tip_allowed === false && trip.final_cents == null ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.tipCashNote}</Text> : null}
          <RatePrompt tripId={id} />
          <ReportProblem api={api} s={s} locale={locale} role="rider" tripId={id} />
          <Button variant="secondary" title={s.closeLabel} onPress={() => dismissTrip(id)} />
        </View>
      ) : null}
      {pushState === 'denied' && CANCELLABLE.includes(status) ? (
        <Pressable onPress={() => { void Linking.openSettings(); }} accessibilityRole="button">
          <Banner tone="warn" text={`${s.notificationsOffRider} ${s.openSettings} ›`} />
        </Pressable>
      ) : null}
      {!api.demo && !liveConnected ? <Banner tone="warn" text={s.liveOffline} /> : null}
      {canCancel && asking ? (
        <CancelReasonPicker
          title={s.cancelWhy}
          reasons={riderReasonsFor(status).map((code) => ({ code, label: s.cancelReasons.rider[code] }))}
          hint={() => s.cancelNoFee}
          noteLabel={s.cancelNote} noteOptionalLabel={s.cancelNoteOptional} confirmLabel={s.cancelConfirm} keepLabel={s.keepTrip}
          pickReasonText={s.cancelPickReason} noteNeededText={s.cancelNoteNeeded}
          busy={busy} error={error}
          onConfirm={(code, note) => { void cancel(code, note); }}
          onKeep={() => { setAsking(false); setError(undefined); }}
        />
      ) : (
        <>
          {error ? <Banner tone="danger" text={error} /> : null}
          {canCancel && !late ? <Button variant="secondary" title={s.cancelTrip} onPress={() => setAsking(true)} /> : null}
          {ended && onRequestAgain ? <Button title={s.requestAgain} onPress={again} loading={busy} /> : null}
          {ended && onChangeTrip ? <Button variant="secondary" title={s.changeTrip} onPress={onChangeTrip} disabled={busy} /> : null}
          {ended && !onChangeTrip ? <Button variant="secondary" title={s.closeLabel} onPress={() => dismissTrip(id)} /> : null}
        </>
      )}
    </Card>
  );
}
