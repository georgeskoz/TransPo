import { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { Banner, Button, CancelReasonPicker, Card, RatingBadge, colors } from '@transpo/ui';
import { errorText, km, money, riderReasonsFor, type RiderCancelReason } from '@transpo/client';
import { useApp } from './app-context';
import { MapPreview } from './map';
import { TipPrompt } from './tip';
import { RatePrompt } from './rate';

const CANCELLABLE = ['requested', 'matched', 'arrived'];
const ON_THE_ROAD = ['matched', 'arrived', 'in_progress', 'picked_up'];

/** Live status of one trip: searching, driver on the way (live on the map, with ETA), arrived, aboard, done. */
export function TripTracker({ id }: { id: string }) {
  const { s, api, live, liveConnected, trips, cancelTrip, loadTrail, pushState, locale } = useApp();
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

  return (
    <Card style={{ borderColor: tone, borderWidth: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: tone }} />
        <Text style={{ fontSize: 18, fontWeight: '800' }}>{s.tripStatus[status]}</Text>
      </View>
      {trip?.driver_rating && ON_THE_ROAD.includes(status) ? <RatingBadge label={s.driverRating} rating={trip.driver_rating} s={s} locale={locale} /> : null}
      {status === 'cancelled' && trip?.cancelled_by === 'driver' ? <Text style={{ color: colors.muted }}>{s.cancelledByDriver}</Text> : null}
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
          {canCancel ? <Button variant="secondary" title={s.cancelTrip} onPress={() => setAsking(true)} /> : null}
        </>
      )}
    </Card>
  );
}
