import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Chip, Field, Label, Screen, colors } from '@transpo/ui';
import { money, type ParcelSize, type Place, type QuoteResponse } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { TripTracker } from '@/src/trip-tracker';
import { PlacePicker, QuoteSummary } from '@/src/components';

const PHONE = /^\+?1?[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{4}$/;

export default function PackageScreen() {
  const { s, api, addTrip, locale } = useApp();
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [size, setSize] = useState<ParcelSize>('small');
  const [weight, setWeight] = useState('1');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [express, setExpress] = useState(false);
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [tripId, setTripId] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => { setQuote(undefined); setDone(undefined); }, [from, to, size, express]);

  const weightKg = Number(weight.replace(',', '.'));
  const phoneOk = PHONE.test(phone.trim());
  const ready = !!from && !!to && weightKg > 0 && name.trim().length > 1 && phoneOk;

  async function getQuote() {
    if (!from || !to) return;
    setBusy(true); setError(undefined);
    try { setQuote(await api.quote({ service_type: 'parcel', pickup: from, dropoff: to })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!from || !to || !quote) return;
    setBusy(true);
    try {
      const trip = await api.createTrip({
        service_type: 'parcel', pickup: from, dropoff: to, pickup_address: from.label, dropoff_address: to.label,
        parcel: { size, weight_kg: weightKg, recipient_name: name.trim(), recipient_phone: phone.trim(), instructions: notes || undefined, is_express: express },
      });
      setTripId(trip.id);
      addTrip({ ...trip, summary: `📦 ${from.label} → ${to.label}` });
      setDone(`${s.requested} · ${money(quote.estimate.total_cents, locale)}${trip.delivery_pin ? ` · ${s.pinHint}: ${trip.delivery_pin}` : ''}`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const sizes: { v: ParcelSize; label: string; hint: string }[] = [
    { v: 'small', label: s.small, hint: s.smallHint }, { v: 'medium', label: s.medium, hint: s.mediumHint }, { v: 'large', label: s.large, hint: s.largeHint },
  ];

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <PlacePicker label={s.from} value={from} onChange={setFrom} exclude={to} />
        <PlacePicker label={s.to} value={to} onChange={setTo} exclude={from} />
      </Card>

      <Card>
        <Label>{s.size}</Label>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {sizes.map((x) => <View key={x.v} style={{ width: '31.5%' }}><Chip label={x.label} hint={x.hint} selected={size === x.v} onPress={() => setSize(x.v)} /></View>)}
        </View>
        <Field label={s.weight} value={weight} onChangeText={setWeight} keyboardType="decimal-pad" />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 15 }}>{s.express}</Text>
          <Switch value={express} onValueChange={setExpress} />
        </View>
      </Card>

      <Card>
        <Field label={s.recipient} value={name} onChangeText={setName} autoComplete="name" />
        <Field label={s.recipientPhone} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel"
          error={phone && !phoneOk ? s.errors.pattern : undefined} />
        <Field label={s.instructions} value={notes} onChangeText={setNotes} multiline />
        <Text style={{ color: colors.muted, fontSize: 13 }}>{s.pinHint}</Text>
      </Card>

      {error ? <Banner tone="danger" text={error} /> : null}
      {quote ? <QuoteSummary q={quote} /> : null}
      {done ? <Banner text={done} /> : null}
      {done && tripId ? <TripTracker id={tripId} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!ready} loading={busy} />
      ) : !done ? (
        <Button title={s.confirmPackage} onPress={confirm} loading={busy} />
      ) : null}
    </Screen>
  );
}
