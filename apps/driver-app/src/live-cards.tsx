import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Button, Card, Field, Row, colors } from '@transpo/ui';
import { ApiError, money, nextStep, type Locale, type LiveTrip, type Strings, type TransPoClient } from '@transpo/client';
import { TaxiMeter } from './taxi-meter';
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
      <Row label={s.from} value={offer.trip.pickup_address ?? fmt(offer.trip.pickup)} />
      <Row label={s.to} value={offer.trip.dropoff_address ?? fmt(offer.trip.dropoff)} />
      <Row label="ETA" value={`${Math.max(1, Math.round(offer.eta_sec / 60))} ${s.minutes}`} />
      {offer.trip.payout_cents != null ? <Row strong label={taxi ? `${s.earnings} (${s.estimate.toLowerCase()})` : s.earnings} value={money(offer.trip.payout_cents, locale)} /> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 2 }}><Button variant="secondary" title={s.decline} onPress={() => onRespond(false)} /></View>
        <View style={{ flex: 3 }}><Button title={s.accept} onPress={() => onRespond(true)} /></View>
      </View>
    </Card>
  );
}

const STEP_LABEL = { arrived: 'stepArrived', in_progress: 'stepStartTaxi', picked_up: 'stepPickedUp' } as const;

export function ActiveTripCard({ trip, api, s, locale, onAdvance }: {
  trip: LiveTrip; api: TransPoClient; s: Strings; locale: Locale;
  onAdvance: (t: LiveTrip, status: 'arrived' | 'in_progress' | 'picked_up' | 'completed', pin?: string) => Promise<void>;
}) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const step = nextStep(trip);
  const taxi = trip.service_type === 'taxi';
  const needsPin = !taxi && step === 'completed';
  const label = step === 'completed' ? (taxi ? s.stepCompleteTaxi : s.stepDeliver) : step ? s[STEP_LABEL[step]] : '';
  const headedTo = trip.status === 'matched' || trip.status === 'arrived' ? trip.pickup : trip.dropoff;

  async function go() {
    if (!step) return;
    setBusy(true); setError(undefined);
    try { await onAdvance(trip, step, needsPin ? pin : undefined); setPin(''); }
    catch (e) { setError(e instanceof ApiError && e.code === 'wrong_delivery_pin' ? `${s.deliveryPin} ✗` : (e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <Card style={{ borderColor: taxi ? colors.taxi : colors.parcel, borderWidth: 2 }}>
      <Text style={{ fontSize: 18, fontWeight: '800' }}>{taxi ? '🚕' : '📦'} {s.tripStatus[trip.status]}</Text>
      <Row label={s.pickupAt} value={trip.pickup_address ?? fmt(trip.pickup)} />
      <Row label={s.to} value={trip.dropoff_address ?? fmt(trip.dropoff)} />
      {trip.parcel?.recipient_name ? <Row label={s.recipient} value={trip.parcel.recipient_name} /> : null}
      {trip.parcel?.instructions ? <Text style={{ color: colors.muted }}>{trip.parcel.instructions}</Text> : null}
      {trip.payout_cents != null ? <Row label={taxi ? `${s.earnings} (${s.estimate.toLowerCase()})` : s.earnings} value={money(trip.payout_cents, locale)} /> : null}
      {taxi ? <TaxiMeter trip={trip} api={api} s={s} locale={locale} /> : null}
      <Text style={{ color: colors.muted }}>→ {fmt(headedTo)}</Text>
      {needsPin ? <Field label={s.deliveryPin} value={pin} onChangeText={setPin} keyboardType="number-pad" maxLength={4} /> : null}
      {error ? <Banner tone="danger" text={error} /> : null}
      {step ? <Button title={label} onPress={go} loading={busy} disabled={needsPin && pin.length !== 4} /> : null}
    </Card>
  );
}

const fmt = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
