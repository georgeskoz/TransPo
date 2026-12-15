import { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { Banner, Button, CancelReasonPicker, Card, RatingBadge, colors } from '@transpo/ui';
import { errorText, km, money, riderReasonsFor, type RiderCancelReason } from '@transpo/client';
import { useApp } from './app-context';
import { MapPreview } from './map';
import { TipPrompt } from './tip';
import { RatePrompt } from './rate';
import { WhenPicker, whenText } from './when-picker';

const CANCELLABLE = ['requested', 'matched', 'arrived'];
const ON_THE_ROAD = ['matched', 'arrived', 'in_progress', 'picked_up'];

/** Live status of one trip: searching, driver on the way (live on the map, with ETA), arrived, aboard, done. */
export function TripTracker({ id }: { id: string }) {
  const { s, api, live, liveConnected, trips, cancelTrip, newDriver, reschedule, loadTrail, pushState, locale } = useApp();
  const [moving, setMoving] = useState<Date>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const trip = live[id];
  const status = trip?.status ?? trips.find((x) => x.id === id)?.status ?? 'requested';
  const onTheRoad = ON_THE_ROAD.includes(status);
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
  async function saveTime() {
    if (!moving) return;
    setBusy(true); setError(undefined);
    try { await reschedule(id, moving.toISOString()); setMoving(undefined); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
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
  const driverReason = status === 'cancelled' && trip?.cancelled_by === 'driver' ? trip.cancel_reason : undefined;
  const cancelledText = driverReason === 'too_many_passengers' ? s.cancelledTooMany : driverReason === 'items_dont_fit' ? s.cancelledItems
    : driverReason === 'rider_no_show' ? s.cancelledNoShow : s.cancelledByDriver;

  return (
    <Card style={{ borderColor: tone, borderWidth: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: tone }} />
        <Text style={{ fontSize: 18, fontWeight: '800' }}>{booked ? s.bookedFor(whenText(booked.scheduled_for!, locale)) : s.tripStatus[status]}</Text>
      </View>
      {trip?.driver_rating && ON_THE_ROAD.includes(status) ? <RatingBadge label={s.driverRating} rating={trip.driver_rating} s={s} locale={locale} /> : null}
      {status === 'cancelled' && trip?.cancelled_by === 'driver' ? <Text style={{ color: colors.muted }}>{cancelledText}</Text> : null}
      {booked ? (
        <View style={{ gap: 8 }}>
          {booked.arrive_by ? <Text>{s.arriveByLine(whenText(booked.arrive_by, locale))}</Text> : null}
          <Text style={{ color: colors.muted }}>{s.bookedNote}</Text>
          {moving ? (
            <>
              <WhenPicker value={moving} onChange={setMoving} s={s} locale={locale} />
              <Button title={s.saveTime} onPress={saveTime} loading={busy} />
              <Button variant="secondary" title={s.keepTrip} onPress={() => { setMoving(undefined); setError(undefined); }} />
            </>
          ) : <Button variant="secondary" title={s.changeTime} onPress={() => setMoving(new Date(booked.scheduled_for!))} />}
        </View>
      ) : null}
      {trip?.passengers && CANCELLABLE.includes(status) ? <Text style={{ color: colors.muted }}>{s.passengers} · {trip.passengers}</Text> : null}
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
      {status === 'matched' && trip?.eta_sec != null ? (
        <Text style={{ fontSize: 16 }}>{s.etaMinutes} {Math.max(1, Math.round(trip.eta_sec / 60))} {s.minutes}</Text>
      ) : null}
      {status === 'in_progress' && trip?.service_type === 'taxi' ? (
        // The driver's running meter (what will be charged), or the estimate until the first reading arrives.
        trip.meter ? (
          <View style={{ backgroundColor: colors.ink, borderRadius: 12, padding: 12, alignItems: 'center' }} accessibilityLabel={`${s.meterRunning} ${money(trip.meter.fare_cents, locale)}`}>
            <Text style={{ color: '#CBD5E1', fontSize: 13 }}>{s.meterRunning}</Text>
            <Text style={{ color: colors.taxi, fontSize: 32, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(trip.meter.fare_cents, locale)}</Text>
            <Text style={{ color: '#CBD5E1' }}>{km(trip.meter.distance_m, locale)} · {s.waitingTime} {Math.floor(trip.meter.wait_seconds / 60)} min</Text>
          </View>
        ) : <Text style={{ color: colors.muted }}>{s.meterRunning} · {s.estimate} {money(trip.total_cents, locale)}</Text>
      ) : null}
      {status === 'completed' && trip ? (
        // End of the ride: the final amount (the meter for taxis), then an optional tip on the card.
        <View style={{ gap: 10 }}>
          <View style={{ alignItems: 'center' }}>
            <Text style={{ color: colors.muted }}>{s.finalFare}</Text>
            <Text style={{ fontSize: 32, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{money(trip.final_cents ?? trip.meter?.fare_cents ?? trip.total_cents, locale)}</Text>
          </View>
          {trip.tip_allowed ? (
            <TipPrompt tripId={id} fareCents={trip.final_cents ?? trip.meter?.fare_cents ?? trip.total_cents} />
          ) : trip.final_cents == null && !api.demo ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{s.tipCashNote}</Text> : null}
          <RatePrompt tripId={id} />
        </View>
      ) : null}
      {trip && onTheRoad ? (
        <MapPreview pickup={trip.pickup} dropoff={trip.dropoff} driver={trip.driver_location} heading={trip.driver_heading} trail={trip.driver_trail} />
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
        </>
      )}
    </Card>
  );
}
