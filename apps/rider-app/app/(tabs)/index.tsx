import { useEffect, useRef, useState } from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import { ApiError, isActive, onRiderScreen } from '@transpo/client';
import { Banner, Button, Card, Chip, Field, Screen, Segmented, colors } from '@transpo/ui';
import { PET_SIZES, errorText, money, type PetSize, type Place, type PromoInfo, type QuoteResponse, type RiderBusinessAccount } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { WhenSheet, firstSlot, whenText, type WhenMode } from '@/src/when-picker';
import { TripTracker } from '@/src/trip-tracker';
import { TripPlanner, filledStops, type StopSlot } from '@/src/trip-planner';
import { QuoteSummary, taxiEstimate } from '@/src/components';
import { PromoField } from '@/src/promo-field';
import { PayChoice, type PayMethod } from '@/src/payment-cards';

export default function RideScreen() {
  const { s, api, addTrip, locale, brand, brandAt, live, dismissed, dismissTrip } = useApp();
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  // Stops between pickup and drop-off (taxi only; the market sets how many, 3 by default).
  const [stops, setStops] = useState<StopSlot[]>([]);
  const via = filledStops(stops);
  const viaKey = via.map((x) => `${x.lat},${x.lng}`).join('|');
  const [airport, setAirport] = useState(false);
  // Party size: 1-4 is any car; 5+ goes only to vans / 6+ seat vehicles. Same fare.
  const [party, setParty] = useState<'std' | '5' | '6' | '7'>('std');
  // Pet / extra cargo: offered only to drivers who accept them. Same fare.
  const [pet, setPet] = useState(false);
  /** Asked with "Pet": drivers choose the largest pet they take. No default, so the size is really the rider's. */
  const [petSize, setPetSize] = useState<PetSize>();
  const [petNote, setPetNote] = useState('');
  const missingPetSize = pet && !petSize;
  const [cargo, setCargo] = useState(false);
  // Several taxis for the same trip (a group needing more than one car), up to the market's limit.
  const [taxis, setTaxis] = useState(1);
  // Ordered for someone else: who rides in each taxi (empty row = the rider ordering rides in that one).
  const [forOthers, setForOthers] = useState(false);
  const [contacts, setContacts] = useState<{ name: string; phone: string }[]>([]);
  /** 409 duplicate_order: the same ride was ordered moments ago; the rider may confirm another taxi. */
  const [duplicate, setDuplicate] = useState(false);
  /** Every taxi of the order just booked here (one, or the group). */
  const [groupIds, setGroupIds] = useState<string[]>([]);
  /** "Order another taxi" while a ride is on: show the form, not the ride (it stays in My trips). */
  const [fresh, setFresh] = useState(false);
  const maxTaxis = brand.max_taxis ?? 3;
  // Now, or booked for later by pickup time or by "I want to be there at" (pickup worked out by the API).
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [mode, setMode] = useState<WhenMode>('pickup');
  const [at, setAt] = useState<Date>(() => firstSlot());
  /** "Choose a time" is open. The ride stays "now" until a time is confirmed there. */
  const [choosing, setChoosing] = useState(false);
  /** Length of the ride, once the route is known (gives the drop-off time). */
  const [tripSec, setTripSec] = useState<number>();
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
  // Cash to the driver or a card. Unset where card payments are off (every ride is paid to the driver).
  const [pay, setPay] = useState<PayMethod>();
  const [cardReady, setCardReady] = useState(true);
  // A note for the driver ("door 3", "big suitcase"), shown on the offer and the trip.
  const [note, setNote] = useState('');
  // Promo code: checked when applied; the discount is taken at the end of a ride paid in the app.
  const [promo, setPromo] = useState<PromoInfo>();
  useEffect(() => { api.businessAccounts().then((r) => setCompanies(r.accounts)).catch(() => undefined); }, [api]);
  const company = companies.find((c) => c.id === payer);
  const cash = !company && pay === 'cash';
  const missingCard = !company && pay === 'card' && !cardReady;

  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => setAirport(!!from?.label.includes('YOW')), [from]);
  useEffect(() => { setQuote(undefined); setDone(undefined); setDuplicate(false); }, [from, to, viaKey, airport, when, mode, at]);
  useEffect(() => { if (taxis > maxTaxis) setTaxis(Math.max(1, maxTaxis)); }, [maxTaxis, taxis]);
  const contactList = forOthers ? Array.from({ length: taxis }, (_, i) => {
    const c = contacts[i];
    return c && c.name.trim() && c.phone.trim() ? { name: c.name.trim(), phone: c.phone.trim() } : null;
  }) : [];
  const missingPassenger = forOthers && !contactList.some(Boolean);

  const req = from && to ? {
    service_type: 'taxi' as const, operator_type: 'taxi' as const, pickup: from, dropoff: to,
    ...(via.length ? { stops: via.map((x) => ({ lat: x.lat, lng: x.lng, address: x.label })) } : {}),
    conditions: airport ? ['airport_pickup'] : [],
    ...(party === 'std' ? {} : { passengers: Number(party) }),
    ...(pet ? { has_pet: true, ...(petSize ? { pet_size: petSize } : {}), ...(petNote.trim() ? { pet_note: petNote.trim() } : {}) } : {}),
    ...(cargo ? { extra_cargo: true } : {}),
    ...(taxis > 1 ? { taxis } : {}),
    ...(contactList.some(Boolean) ? { passenger_contacts: contactList } : {}),
    ...(when === 'now' ? {} : mode === 'pickup' ? { scheduled_for: at.toISOString() } : { arrive_by: at.toISOString() }),
    ...(note.trim() ? { rider_note: note.trim() } : {}),
    ...(promo && !company && !cash ? { promo_code: promo.code } : {}),
    ...(pay && !company ? { payment_method: pay } : {}),
    ...(company ? { bill_to: { business_id: company.id, ...(reference.trim() ? { reference: reference.trim() } : {}) } } : {}),
  } : undefined;
  const sched = quote?.schedule;

  async function getQuote() {
    if (!req) return;
    setBusy(true); setError(undefined);
    try { setQuote(await api.quote(req)); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function book(extra: { client_ref?: string; allow_duplicate?: boolean } = {}) {
    if (!req || !quote) return;
    const trip = await bookTrip(api, s, { ...req, ...extra, pickup_address: from!.label, dropoff_address: to!.label });
    if (tripId) dismissTrip(tripId); // the ended request makes way for the new one
    const all = trip.group?.trips ?? [trip];
    setTripId(trip.id);
    setGroupIds(all.map((x) => x.id));
    setLater(!!trip.scheduled_for);
    setDuplicate(false);
    const summary = [from!.label, ...via.map((x) => x.label), to!.label].join(' → ');
    for (const x of [...all].reverse()) {
      const label = [all.length > 1 && x.group_seq ? s.taxiOf(x.group_seq, all.length) : null, x.passenger_name ? s.rideFor(x.passenger_name) : null].filter(Boolean).join(' · ');
      addTrip({ ...x, summary: label ? `${label} · ${summary}` : summary });
    }
    setDone(trip.scheduled_for
      ? s.bookedFor(whenText(trip.scheduled_for, locale)) : s.requested); // the fare range is on the trip card
  }

  // One reference per press: a second tap, or the app retrying, gets the same taxis back, not new ones.
  async function confirm(allowDuplicate = false) {
    if (busy) return;
    setBusy(true); setError(undefined);
    const ref = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try { await book({ client_ref: ref, ...(allowDuplicate ? { allow_duplicate: true } : {}) }); } catch (e) {
      if (e instanceof ApiError && e.code === 'duplicate_order') setDuplicate(true);
      setError(errorText(e, locale));
    } finally { setBusy(false); }
  }

  // After "No driver available" or a cancel: back to the addresses (kept), to change them and ask again.
  function changeTrip() {
    if (tripId) dismissTrip(tripId);
    setTripId(undefined); setGroupIds([]); setDone(undefined); setQuote(undefined); setError(undefined); setDuplicate(false);
  }

  // "Order another taxi" while a ride is on: a new, separate ride (another route, another person).
  // The ride under way keeps going and stays in My trips.
  function orderAnother() {
    setTripId(undefined); setGroupIds([]); setDone(undefined); setQuote(undefined); setError(undefined); setDuplicate(false);
    resetTrip(); setWhen('now'); setAt(firstSlot()); setTaxis(1); setPet(false); setPetSize(undefined); setPetNote(''); setCargo(false); setForOthers(false); setContacts([]); setFresh(true);
  }

  // "Reset trip": empty pickup and drop-off and start over.
  function resetTrip() {
    setFrom(undefined); setTo(undefined); setStops([]); setQuote(undefined); setDone(undefined); setError(undefined);
  }

  // After booking for later: back to an empty form (the booked ride stays in My trips).
  function bookAnother() {
    changeTrip(); resetTrip(); setWhen('now'); setAt(firstSlot());
  }

  // The ride on screen: the one booked here, or (app reopened) an open, just-finished or driver-cancelled one from the live feed.
  const shownId = tripId ?? (fresh ? undefined : Object.values(live).find((t) => !dismissed.includes(t.id) && onRiderScreen(t) && t.service_type === 'taxi' && !t.booked)?.id);
  const shown = shownId ? live[shownId] : undefined;
  // Closed from the end-of-ride screen: start fresh.
  const closed = !!tripId && dismissed.includes(tripId);
  const reset = useRef(changeTrip);
  reset.current = changeTrip;
  useEffect(() => { if (closed) { reset.current(); setFrom(undefined); setTo(undefined); setStops([]); } }, [closed]);

  const activeCount = Object.values(live).filter((t) => isActive(t) && t.service_type === 'taxi').length;
  if (shownId && !closed && (tripId || shown)) {
    return (
      <Screen>
        {api.demo ? <Banner text={s.demoMode} /> : null}
        {error ? <Banner tone="danger" text={error} /> : null}
        {groupIds.length > 1 ? groupIds.map((gid) => <TripTracker key={gid} id={gid} />)
          : <TripTracker id={shownId} onRequestAgain={tripId && req && quote ? () => book() : undefined} onChangeTrip={tripId ? changeTrip : undefined} />}
        {done ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{done}</Text> : null}
        {tripId && later && (shown?.booked ?? true) ? <Button variant="secondary" title={s.bookAnother} onPress={bookAnother} />
          : shown && isActive(shown) && !shown.booked ? <Button variant="secondary" title={s.orderAnother} onPress={orderAnother} /> : null}
      </Screen>
    );
  }

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      {fresh && activeCount ? <Banner text={s.ridesInProgress(activeCount)} /> : null}
      <Card>
        <TripPlanner from={from} to={to} onFrom={setFrom} onTo={setTo} onReset={resetTrip}
          stops={stops} onStops={setStops} maxStops={brand.max_stops ?? 3} onRoute={(r) => setTripSec(r?.duration_s)} />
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

      {/* Ride options in one compact card: passengers, taxis, who rides, who pays, when. */}
      {from && to ? (
        <Card style={{ gap: 12 }}>
          <View style={{ gap: 4 }}>
            <OptionLabel>{s.passengers}</OptionLabel>
            <Segmented compact value={party} onChange={(v) => { setParty(v); setDone(undefined); }}
              options={[{ value: 'std', label: s.partyStandard }, { value: '5', label: '5' }, { value: '6', label: '6' }, { value: '7', label: '7' }]} />
            {party !== 'std' ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.largeVehicleHint}</Text> : null}
          </View>

          <View style={{ gap: 4 }}>
            <OptionLabel>{s.rideOptions}</OptionLabel>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip label={s.optionPet} selected={pet} onPress={() => { setPet(!pet); setDone(undefined); }} />
              <Chip label={s.optionCargo} selected={cargo} onPress={() => { setCargo(!cargo); setDone(undefined); }} />
            </View>
            {pet ? (
              <View style={{ marginTop: 6, gap: 6 }}>
                <OptionLabel>{s.petSizeTitle}</OptionLabel>
                <Segmented<PetSize | ''> compact value={petSize ?? ''} onChange={(v) => { if (v) setPetSize(v); setDone(undefined); }}
                  options={PET_SIZES.map((v) => ({ value: v, label: s.petSizes[v] }))} />
                {petSize ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.petSizeHints[petSize]}</Text>
                  : <Text style={{ color: colors.danger, fontSize: 13 }}>{s.petSizeNeeded}</Text>}
                <Field label={s.petNote} placeholder={s.petNoteHint} value={petNote} onChangeText={setPetNote} maxLength={80} />
                <Text style={{ color: colors.muted, fontSize: 13 }}>{s.optionPetHint}</Text>
              </View>
            ) : null}
            {cargo ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.optionCargoHint}</Text> : null}
          </View>

          {maxTaxis > 1 ? (
            <View style={{ gap: 4 }}>
              <OptionLabel>{s.taxisTitle}</OptionLabel>
              <Segmented compact value={String(taxis)} onChange={(v) => { setTaxis(Number(v)); setDone(undefined); setDuplicate(false); }}
                options={Array.from({ length: maxTaxis }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
              {taxis > 1 ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.taxisHint(taxis)}</Text> : null}
            </View>
          ) : null}

          <View style={{ gap: 4 }}>
            <OptionLabel>{s.whoRides}</OptionLabel>
            <Segmented compact value={forOthers ? 'other' : 'me'} onChange={(v) => setForOthers(v === 'other')}
              options={[{ value: 'me', label: s.rideMe }, { value: 'other', label: s.rideSomeoneElse }]} />
            {forOthers ? (
              <View style={{ marginTop: 6, gap: 8 }}>
                <Text style={{ color: colors.muted, fontSize: 13 }}>{s.passengerHint}{taxis > 1 ? ` ${s.passengerOptional}` : ''}</Text>
                {Array.from({ length: taxis }, (_, i) => (
                  <View key={i} style={{ gap: 6 }}>
                    {taxis > 1 ? <Text style={{ fontWeight: '700' }}>{s.passengerTaxi(i + 1)}</Text> : null}
                    {(['name', 'phone'] as const).map((k) => (
                      <TextInput key={k} value={contacts[i]?.[k] ?? ''} placeholder={k === 'name' ? s.passengerName : s.passengerPhone}
                        accessibilityLabel={`${k === 'name' ? s.passengerName : s.passengerPhone}${taxis > 1 ? ` ${i + 1}` : ''}`}
                        keyboardType={k === 'phone' ? 'phone-pad' : 'default'} autoComplete={k === 'phone' ? 'tel' : 'name'}
                        onChangeText={(v) => setContacts((prev) => { const next = [...prev]; next[i] = { ...{ name: '', phone: '' }, ...next[i], [k]: v }; return next; })}
                        style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 10, fontSize: 15 }} />
                    ))}
                  </View>
                ))}
                {missingPassenger ? <Text style={{ color: colors.danger }}>{s.needPassenger}</Text> : null}
              </View>
            ) : null}
          </View>

          {companies.length ? (
            <View style={{ gap: 4 }}>
              <OptionLabel>{s.payWho}</OptionLabel>
              <Segmented compact value={payer} onChange={(v) => { setPayer(v); setDone(undefined); }}
                options={[{ value: 'me', label: s.payMe }, ...companies.map((c) => ({ value: c.id, label: c.name }))]} />
              {company ? (
                <View style={{ marginTop: 6, gap: 6 }}>
                  <Text style={{ color: colors.muted, fontSize: 13 }}>{s.businessNote}</Text>
                  <Field label={company.require_reference ? s.businessRefRequired : s.businessRef} value={reference} onChangeText={setReference} maxLength={100} />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Cash or card (a company account pays by invoice instead). */}
          {!company ? (
            <PayChoice title={s.payHow} value={pay} onChange={(v) => { setPay(v); setDone(undefined); setError(undefined); }} onCardReady={setCardReady}
              cashNote={forOthers ? s.payCashOther : s.payCashNote} />
          ) : null}

          <View style={{ gap: 4 }}>
            <OptionLabel>{s.whenTitle}</OptionLabel>
            <Segmented compact value={when} onChange={(v) => (v === 'later' ? setChoosing(true) : setWhen('now'))}
              options={[{ value: 'now', label: s.whenNow }, { value: 'later', label: s.whenLater }]} />
            {when === 'later' ? (
              <Pressable onPress={() => setChoosing(true)} accessibilityRole="button" accessibilityHint={s.changeTime}
                style={{ marginTop: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 12, borderRadius: 12, backgroundColor: colors.brandSoft }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.muted, fontSize: 13 }}>{mode === 'arrive' ? s.whenArrive : s.whenPickup}</Text>
                  <Text style={{ color: colors.ink, fontSize: 17, fontWeight: '800' }}>{whenText(at.toISOString(), locale)}</Text>
                </View>
                <Text style={{ color: colors.brand, fontWeight: '700' }}>{s.change}</Text>
              </Pressable>
            ) : null}
            <WhenSheet visible={choosing} value={at} mode={mode} canArrive tripSec={tripSec} doneTitle={s.confirmTime} s={s} locale={locale}
              onDone={(d, m) => { setAt(d); setMode(m); setWhen('later'); setChoosing(false); }} onClose={() => setChoosing(false)} />
          </View>
        </Card>
      ) : null}

      {from && to ? (
        <Card>
          <Field label={s.noteForDriver} placeholder={s.noteForDriverHint} value={note} onChangeText={setNote} maxLength={200} multiline />
        </Card>
      ) : null}

      {from && to && !company && !cash ? (
        <PromoField service="taxi" quote={quote} promo={promo} onChange={setPromo} />
      ) : null}

      {error ? <Banner tone="danger" text={error} /> : null}
      {sched ? (
        <Banner tone={sched.error ? 'danger' : 'info'} text={sched.error ? errorText({ code: sched.error }, locale)
          : `${s.suggestedPickup(whenText(sched.pickup_at, locale), sched.trip_min)}. ${s.bookedNote}`} />
      ) : null}
      {quote ? <QuoteSummary q={quote} cash={cash} /> : null}
      {quote && taxis > 1 ? <Text style={{ color: colors.muted, textAlign: 'center' }}>{`${taxis} × ${taxiEstimate(quote.estimate.total_cents, locale)}`}</Text> : null}
      {duplicate ? <Button variant="secondary" title={s.duplicateAnyway} onPress={() => confirm(true)} loading={busy} disabled={missingPetSize || missingCard} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!req || missingPetSize} loading={busy} />
      ) : !done ? (
        <Button title={when === 'now' ? s.confirmRide : s.bookLater} onPress={() => confirm()} loading={busy} disabled={!!sched?.error || missingPassenger || missingPetSize || missingCard || (!!company?.require_reference && !reference.trim())} />
      ) : null}
    </Screen>
  );
}

/** Small heading above each ride option (lighter than the card titles, to keep the card short). */
function OptionLabel({ children }: { children: React.ReactNode }) {
  return <Text style={{ fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{children}</Text>;
}
