import { useEffect, useRef, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { isActive } from '@transpo/client';
import { Banner, Button, Card, Label, Screen, Segmented, colors } from '@transpo/ui';
import { errorText, money, type Place, type QuoteResponse } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { TripTracker } from '@/src/trip-tracker';
import { TripPlanner } from '@/src/trip-planner';
import { QuoteSummary } from '@/src/components';

export default function RideScreen() {
  const { s, api, addTrip, locale, brandAt, live, dismissed, dismissTrip } = useApp();
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [airport, setAirport] = useState(false);
  // Party size: 1-4 is any car; 5+ goes only to vans / 6+ seat vehicles. Same fare.
  const [party, setParty] = useState<'std' | '5' | '6' | '7'>('std');
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [tripId, setTripId] = useState<string>();
  const [error, setError] = useState<string>();

  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => setAirport(!!from?.label.includes('YOW')), [from]);
  useEffect(() => { setQuote(undefined); setDone(undefined); }, [from, to, airport]);

  const req = from && to ? {
    service_type: 'taxi' as const, operator_type: 'taxi' as const, pickup: from, dropoff: to,
    conditions: airport ? ['airport_pickup'] : [],
    ...(party === 'std' ? {} : { passengers: Number(party) }),
  } : undefined;

  async function getQuote() {
    if (!req) return;
    setBusy(true); setError(undefined);
    try { setQuote(await api.quote(req)); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function book() {
    if (!req || !quote) return;
    const trip = await bookTrip(api, s, { ...req, pickup_address: from!.label, dropoff_address: to!.label });
    if (tripId) dismissTrip(tripId); // the ended request makes way for the new one
    setTripId(trip.id);
    addTrip({ ...trip, summary: `${from!.label} → ${to!.label}` });
    setDone(`${s.requested} · ${s.estimate} ${money(quote.estimate.total_cents, locale)}`);
  }

  async function confirm() {
    setBusy(true); setError(undefined);
    try { await book(); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  // After "No driver available" or a cancel: back to the addresses (kept), to change them and ask again.
  function changeTrip() {
    if (tripId) dismissTrip(tripId);
    setTripId(undefined); setDone(undefined); setQuote(undefined); setError(undefined);
  }

  // The ride on screen: the one booked here, or (app reopened) an open or just-finished one from the live feed.
  const shownId = tripId ?? Object.values(live).find((t) => !dismissed.includes(t.id) && (isActive(t) || t.status === 'completed') && t.service_type === 'taxi')?.id;
  const shown = shownId ? live[shownId] : undefined;
  // Closed from the end-of-ride screen: start fresh.
  const closed = !!tripId && dismissed.includes(tripId);
  const reset = useRef(changeTrip);
  reset.current = changeTrip;
  useEffect(() => { if (closed) { reset.current(); setFrom(undefined); setTo(undefined); } }, [closed]);

  if (shownId && !closed && (tripId || shown)) {
    return (
      <Screen>
        {api.demo ? <Banner text={s.demoMode} /> : null}
        {error ? <Banner tone="danger" text={error} /> : null}
        <TripTracker id={shownId} onRequestAgain={tripId && req && quote ? book : undefined} onChangeTrip={tripId ? changeTrip : undefined} />
        {done ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{done}</Text> : null}
      </Screen>
    );
  }

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <TripPlanner from={from} to={to} onFrom={setFrom} onTo={setTo} />
      </Card>

      {/* No tip at booking: the rider can add one at the end, on the final meter fare. */}
      {from?.side === 'ON' ? (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 15 }}>{s.airportPickup}</Text>
            <Switch value={airport} onValueChange={setAirport} />
          </View>
        </Card>
      ) : null}

      {from && to ? (
        <Card>
          <Label>{s.passengers}</Label>
          <Segmented value={party} onChange={(v) => { setParty(v); setDone(undefined); }}
            options={[{ value: 'std', label: s.partyStandard }, { value: '5', label: '5' }, { value: '6', label: '6' }, { value: '7', label: '7' }]} />
          {party !== 'std' ? <Text style={{ color: colors.muted, marginTop: 6 }}>{s.largeVehicleHint}</Text> : null}
        </Card>
      ) : null}

      {error ? <Banner tone="danger" text={error} /> : null}
      {quote ? <QuoteSummary q={quote} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!req} loading={busy} />
      ) : !done ? (
        <Button title={s.confirmRide} onPress={confirm} loading={busy} />
      ) : null}
    </Screen>
  );
}
