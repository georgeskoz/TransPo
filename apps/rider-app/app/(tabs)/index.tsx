import { useEffect, useRef, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { isActive } from '@transpo/client';
import { Banner, Button, Card, Field, Label, Screen, Segmented, colors } from '@transpo/ui';
import { errorText, money, type Place, type QuoteResponse, type RiderBusinessAccount } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { WhenPicker, firstSlot, whenText } from '@/src/when-picker';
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
  // Now, or booked for later by pickup time or by "I want to be there at" (pickup worked out by the API).
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [mode, setMode] = useState<'pickup' | 'arrive'>('pickup');
  const [at, setAt] = useState<Date>(() => firstSlot());
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  /** The ride just booked here is for later (not searching yet). */
  const [later, setLater] = useState(false);
  const [tripId, setTripId] = useState<string>();
  const [error, setError] = useState<string>();
  // Company accounts this rider may bill to (an office booking for employees or customers).
  const [companies, setCompanies] = useState<RiderBusinessAccount[]>([]);
  const [payer, setPayer] = useState<string>('me');
  const [reference, setReference] = useState('');
  const [guest, setGuest] = useState({ name: '', phone: '' });
  useEffect(() => { api.businessAccounts().then((r) => setCompanies(r.accounts)).catch(() => undefined); }, [api]);
  const company = companies.find((c) => c.id === payer);

  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => setAirport(!!from?.label.includes('YOW')), [from]);
  useEffect(() => { setQuote(undefined); setDone(undefined); }, [from, to, airport, when, mode, at]);

  const req = from && to ? {
    service_type: 'taxi' as const, operator_type: 'taxi' as const, pickup: from, dropoff: to,
    conditions: airport ? ['airport_pickup'] : [],
    ...(party === 'std' ? {} : { passengers: Number(party) }),
    ...(when === 'now' ? {} : mode === 'pickup' ? { scheduled_for: at.toISOString() } : { arrive_by: at.toISOString() }),
    ...(company ? { bill_to: { business_id: company.id, ...(reference.trim() ? { reference: reference.trim() } : {}) } } : {}),
    ...(company && guest.name.trim() ? { passenger: { name: guest.name.trim(), ...(guest.phone.trim() ? { phone: guest.phone.trim() } : {}) } } : {}),
  } : undefined;
  const sched = quote?.schedule;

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
    setLater(!!trip.scheduled_for);
    addTrip({ ...trip, summary: `${from!.label} → ${to!.label}` });
    setDone(trip.scheduled_for
      ? `${s.bookedFor(whenText(trip.scheduled_for, locale))} · ${s.estimate} ${money(quote.estimate.total_cents, locale)}`
      : `${s.requested} · ${s.estimate} ${money(quote.estimate.total_cents, locale)}`);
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

  // "Reset trip": empty pickup and drop-off and start over.
  function resetTrip() {
    setFrom(undefined); setTo(undefined); setQuote(undefined); setDone(undefined); setError(undefined);
  }

  // After booking for later: back to an empty form (the booked ride stays in My trips).
  function bookAnother() {
    changeTrip(); resetTrip(); setWhen('now'); setAt(firstSlot());
  }

  // The ride on screen: the one booked here, or (app reopened) an open or just-finished one from the live feed.
  const shownId = tripId ?? Object.values(live).find((t) => !dismissed.includes(t.id) && (isActive(t) || t.status === 'completed') && t.service_type === 'taxi' && !t.booked)?.id;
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
        {tripId && later && (shown?.booked ?? true) ? <Button variant="secondary" title={s.bookAnother} onPress={bookAnother} /> : null}
      </Screen>
    );
  }

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <TripPlanner from={from} to={to} onFrom={setFrom} onTo={setTo} onReset={resetTrip} />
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

      {from && to && companies.length ? (
        <Card>
          <Label>{s.payWho}</Label>
          <Segmented value={payer} onChange={(v) => { setPayer(v); setDone(undefined); }}
            options={[{ value: 'me', label: s.payMe }, ...companies.map((c) => ({ value: c.id, label: c.name }))]} />
          {company ? (
            <View style={{ marginTop: 10, gap: 6 }}>
              <Text style={{ color: colors.muted }}>{s.businessNote}</Text>
              <Field label={company.require_reference ? s.businessRefRequired : s.businessRef} value={reference} onChangeText={setReference} maxLength={100} />
              <Field label={s.passengerName} value={guest.name} onChangeText={(v) => setGuest({ ...guest, name: v })} maxLength={120} />
              {guest.name.trim() ? <Field label={s.passengerPhone} value={guest.phone} onChangeText={(v) => setGuest({ ...guest, phone: v })} keyboardType="phone-pad" maxLength={30} /> : null}
            </View>
          ) : null}
        </Card>
      ) : null}

      {from && to ? (
        <Card>
          <Label>{s.whenTitle}</Label>
          <Segmented value={when} onChange={setWhen}
            options={[{ value: 'now', label: s.whenNow }, { value: 'later', label: s.whenLater }]} />
          {when === 'later' ? (
            <View style={{ marginTop: 10, gap: 6 }}>
              <Segmented value={mode} onChange={setMode}
                options={[{ value: 'pickup', label: s.whenPickup }, { value: 'arrive', label: s.whenArrive }]} />
              <Text style={{ color: colors.muted }}>{mode === 'arrive' ? s.whenArriveHint : s.whenPickupHint}</Text>
              <WhenPicker value={at} onChange={setAt} s={s} locale={locale} />
            </View>
          ) : null}
        </Card>
      ) : null}

      {error ? <Banner tone="danger" text={error} /> : null}
      {sched ? (
        <Banner tone={sched.error ? 'danger' : 'info'} text={sched.error ? errorText({ code: sched.error }, locale)
          : `${s.suggestedPickup(whenText(sched.pickup_at, locale), sched.trip_min)}. ${s.bookedNote}`} />
      ) : null}
      {quote ? <QuoteSummary q={quote} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!req} loading={busy} />
      ) : !done ? (
        <Button title={when === 'now' ? s.confirmRide : s.bookLater} onPress={confirm} loading={busy} disabled={!!sched?.error || (!!company?.require_reference && !reference.trim())} />
      ) : null}
    </Screen>
  );
}
