import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Label, Screen, colors } from '@transpo/ui';
import { errorText, money, type Place, type QuoteResponse } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { TripTracker } from '@/src/trip-tracker';
import { TripPlanner } from '@/src/trip-planner';
import { QuoteSummary, TipPicker } from '@/src/components';

export default function RideScreen() {
  const { s, api, addTrip, locale , brandAt } = useApp();
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [tip, setTip] = useState(0.15);
  const [airport, setAirport] = useState(false);
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [tripId, setTripId] = useState<string>();
  const [error, setError] = useState<string>();

  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => setAirport(!!from?.label.includes('YOW')), [from]);
  useEffect(() => { setQuote(undefined); setDone(undefined); }, [from, to, tip, airport]);

  const req = from && to ? {
    service_type: 'taxi' as const, operator_type: 'taxi' as const, pickup: from, dropoff: to, tip_rate: tip,
    conditions: airport ? ['airport_pickup'] : [],
  } : undefined;

  async function getQuote() {
    if (!req) return;
    setBusy(true); setError(undefined);
    try { setQuote(await api.quote(req)); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!req || !quote) return;
    setBusy(true);
    try {
      const trip = await bookTrip(api, s, { ...req, pickup_address: from!.label, dropoff_address: to!.label });
      setTripId(trip.id);
      addTrip({ ...trip, summary: `${from!.label} → ${to!.label}` });
      setDone(`${s.requested} · ${s.estimate} ${money(quote.estimate.total_cents, locale)}`);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <TripPlanner from={from} to={to} onFrom={setFrom} onTo={setTo} />
      </Card>

      <Card>
        {from?.side === 'ON' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 15 }}>{s.airportPickup}</Text>
            <Switch value={airport} onValueChange={setAirport} />
          </View>
        ) : null}
        <TipPicker value={tip} onChange={setTip} />
      </Card>

      {error ? <Banner tone="danger" text={error} /> : null}
      {quote ? <QuoteSummary q={quote} /> : null}
      {done ? <Banner text={done} /> : null}
      {done && tripId ? <TripTracker id={tripId} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!req} loading={busy} />
      ) : !done ? (
        <Button title={s.confirmRide} onPress={confirm} loading={busy} />
      ) : null}
    </Screen>
  );
}
