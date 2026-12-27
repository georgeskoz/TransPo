import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, Share, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Chip, Field, Label, Screen, colors, displayPhone } from '@transpo/ui';
import { ApiError, driverCancelled, errorText, maxBoxes, money, type ParcelSize, type Place, type PromoInfo, type Trip } from '@transpo/client';
import { CourierHome, type CourierStart } from '@/src/courier-home';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { BoxLabels } from '@/src/box-labels';
import { DeliveryReview, type SpeedQuotes } from '@/src/delivery-review';
import { DeliveryStop, emptyStop, proofFor, stopReady, type StopForm } from '@/src/delivery-stop';
import { PayLine } from '@/src/payment-cards';
import { TripTracker } from '@/src/trip-tracker';
import { TripPlanner } from '@/src/trip-planner';
import { PromoField } from '@/src/promo-field';

const MAX_KG = 50;
const STEPS = ['route', 'stops', 'parcel', 'review'] as const;
type Step = (typeof STEPS)[number];

/** Send or receive a package: addresses, who and where at each end, the package, then the review with the price. */
export default function PackageScreen() {
  const { s, api, account, addTrip, locale, brandAt, live, dismissed } = useApp();
  /** Send or receive, chosen on the courier home; undefined = the home is showing. */
  const [kind, setKind] = useState<CourierStart['kind']>();
  const [step, setStep] = useState<Step>('route');
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [pickup, setPickup] = useState<StopForm>(emptyStop());
  const [dropoff, setDropoff] = useState<StopForm>(emptyStop());
  const [ifAbsent, setIfAbsent] = useState(false);
  const [size, setSize] = useState<ParcelSize>('small');
  const [boxes, setBoxes] = useState(1);
  const [weight, setWeight] = useState('1');
  const [contents, setContents] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [express, setExpress] = useState(false);
  const [quotes, setQuotes] = useState<SpeedQuotes>();
  const [cardReady, setCardReady] = useState(true);
  /** 409 duplicate_order: the same delivery was ordered moments ago; the customer may confirm another. */
  const [duplicate, setDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [booked, setBooked] = useState<Trip>();
  const [trackingUrl, setTrackingUrl] = useState<string>();
  const [error, setError] = useState<string>();
  // Promo code (delivery or taxi+delivery codes): the discount is taken when the delivery is paid in the app.
  const [promo, setPromo] = useState<PromoInfo>();

  // Closed from the tracker (cancelled, not taken or delivered): back to the courier home.
  const closed = !!booked && dismissed.includes(booked.id);
  useEffect(() => { if (closed) { setBooked(undefined); setKind(undefined); } }, [closed]);

  const weightKg = Number(weight.replace(',', '.'));
  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => { setBoxes((n) => Math.min(n, maxBoxes(size))); }, [size]);
  // Price depends on route, size and weight; a change needs new quotes. The declaration is about these contents.
  useEffect(() => { setQuotes(undefined); setDuplicate(false); }, [from, to, size, weightKg]);
  useEffect(() => { setAgreed(false); }, [contents]);

  const weightOk = weightKg > 0 && weightKg <= MAX_KG;
  const proof = proofFor(dropoff, ifAbsent);
  const ready: Record<Step, boolean> = {
    route: !!from && !!to,
    stops: stopReady(pickup) && stopReady(dropoff),
    parcel: weightOk && contents.trim().length > 1,
    review: agreed && cardReady,
  };
  const sizeLabel = { small: s.small, medium: s.medium, large: s.large };

  /** "Start over", on every step: the whole form is emptied (addresses, contacts, boxes, size...), back at the addresses. */
  const [resets, setResets] = useState(0);
  const [blank, setBlank] = useState(false);
  function startOver() {
    if (!kind) return;
    start({ kind }); setBlank(true); setResets((n) => n + 1);
  }

  /** From the courier home: an empty form, with what the choice already tells us filled in. */
  function start(x: CourierStart) {
    const me = { name: account?.full_name ?? '', phone: account?.phone ? displayPhone(account.phone) : '' };
    setFrom(undefined); setTo(undefined); setError(undefined); setPromo(undefined); setTrackingUrl(undefined);
    setBlank(false); setBooked(undefined); setQuotes(undefined); setDuplicate(false); setAgreed(false); setContents(''); setIfAbsent(false); setCardReady(true);
    setSize(x.size ?? 'small'); setBoxes(1); setWeight(x.size === 'medium' ? '5' : '1'); setExpress(false);
    // The customer is at one end: they hand the package over (send) or get it (receive).
    setPickup(emptyStop({ notes: x.note ?? '', ...(x.kind === 'send' ? me : {}) }));
    setDropoff(emptyStop(x.kind === 'receive' ? me : {}));
    setStep('route'); setKind(x.kind);
  }

  // Another address: the apartment and entry code typed for the old one no longer apply.
  function chooseFrom(p?: Place) { if (p?.label !== from?.label) setPickup((x) => ({ ...x, unit: '' })); setFrom(p); }
  function chooseTo(p?: Place) { if (p?.label !== to?.label) setDropoff((x) => ({ ...x, unit: '' })); setTo(p); }

  async function next() {
    if (step !== 'parcel') { setError(undefined); setStep(STEPS[STEPS.indexOf(step) + 1]!); return; }
    if (!from || !to) return;
    setBusy(true); setError(undefined);
    try {
      const at = (is_express: boolean) => api.quote({ service_type: 'parcel', pickup: from, dropoff: to, parcel: { size, weight_kg: weightKg, is_express } });
      const [standard, fast] = await Promise.all([at(false), at(true)]);
      setQuotes({ standard, express: fast }); setStep('review');
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  function back() {
    setError(undefined); setDuplicate(false);
    if (step === 'route') setKind(undefined); else setStep(STEPS[STEPS.indexOf(step) - 1]!);
  }

  // One reference per press: a second tap, or the app retrying, gets the same delivery back, not a second one.
  const pressed = useRef(false);
  async function confirm(allowDuplicate = false) {
    if (!from || !to || !quotes || pressed.current) return;
    pressed.current = true;
    setBusy(true); setError(undefined);
    try {
      const trip = await bookTrip(api, s, {
        service_type: 'parcel', pickup: from, dropoff: to, pickup_address: from.label, dropoff_address: to.label,
        client_ref: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        ...(allowDuplicate ? { allow_duplicate: true } : {}),
        ...(promo ? { promo_code: promo.code } : {}),
        parcel: {
          size, boxes, weight_kg: weightKg, contents: contents.trim(), declared: true, is_express: express, proof_required: proof,
          recipient_name: dropoff.name.trim(), recipient_phone: dropoff.phone.trim(),
          pickup_instructions: pickup.notes.trim() || undefined, dropoff_instructions: dropoff.notes.trim() || undefined,
          pickup_details: {
            place: pickup.place, unit: pickup.unit.trim() || undefined, spot: pickup.spot === 'curb' ? 'curb' : 'door',
            contact_name: pickup.name.trim(), contact_phone: pickup.phone.trim(),
          },
          dropoff_details: { place: dropoff.place, unit: dropoff.unit.trim() || undefined, spot: dropoff.spot },
        },
      });
      setDuplicate(false);
      setBooked(trip);
      setTrackingUrl(trip.tracking_url);
      addTrip({ ...trip, summary: `📦 ${from.label} → ${to.label}` });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'duplicate_order') setDuplicate(true);
      else setError(errorText(e, locale));
    } finally { pressed.current = false; setBusy(false); }
  }

  async function share() {
    if (!trackingUrl) return;
    const msg = `${s.trackTitle}: ${trackingUrl}${booked?.delivery_pin ? `\n${s.deliveryPin}: ${booked.delivery_pin}` : ''}`;
    await Share.share({ message: msg, url: trackingUrl }).catch(() => undefined);
  }

  async function rotateLink() {
    if (!booked) return;
    try { setTrackingUrl((await api.newTrackingLink(booked.id)).tracking_url); } catch (e) { setError(errorText(e, locale)); }
  }

  if (!kind) {
    return (
      <Screen key="home">
        {api.demo ? <Banner text={s.demoMode} /> : null}
        {/* Deliveries the courier cancelled: said here too, until the customer closes them. */}
        {Object.values(live).filter((t) => t.service_type === 'parcel' && driverCancelled(t) && !dismissed.includes(t.id)).map((t) => <TripTracker key={t.id} id={t.id} />)}
        <CourierHome onStart={start} />
      </Screen>
    );
  }

  const title = kind === 'send' ? s.courier.sendTitle : s.courier.receiveTitle;

  if (booked) {
    const now = live[booked.id];
    const over = now?.status === 'cancelled' || now?.status === 'unfulfilled';
    const tracker = <TripTracker id={booked.id} onRequestAgain={over && quotes ? () => confirm() : undefined} />;
    // The courier cancelled: that comes first, not below the PIN and the link. Once it is over, those no longer apply.
    const first = over || (!!now && driverCancelled(now));
    // No way back by accident: the delivery PIN is only shown here.
    return (
      <Screen key="booked">
        {api.demo ? <Banner text={s.demoMode} /> : null}
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{title}</Text>
        {error ? <Banner tone="danger" text={error} /> : null}
        {first ? tracker : null}
        {over ? null : <Card>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.requested} · {money(booked.total_cents, locale)}</Text>
          <Text style={{ color: colors.muted }}>{express ? s.timing.express : s.timing.standard}</Text>
          {booked.parcel?.label_code ? <BoxLabels code={booked.parcel.label_code} boxes={booked.parcel.boxes ?? 1} other={kind === 'receive'} /> : null}
          {booked.delivery_pin ? (
            <View>
              <Text style={{ color: colors.muted }}>{s.pinHint}</Text>
              <Text style={{ fontSize: 32, fontWeight: '800', letterSpacing: 6 }}>{booked.delivery_pin}</Text>
            </View>
          ) : null}
          {trackingUrl ? (
            <View style={{ gap: 8 }}>
              <Label>{s.trackingLink}</Label>
              <Text selectable style={{ color: colors.brand }} onPress={() => Linking.openURL(trackingUrl)}>{trackingUrl}</Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{booked.delivery_pin ? s.recipientTexted : s.recipientTextedNoPin}</Text>
              <Button title={s.shareTracking} onPress={share} />
              <Button variant="secondary" title={s.newTrackingLink} onPress={rotateLink} />
            </View>
          ) : null}
        </Card>}
        {first ? null : tracker}
        <Button variant="secondary" title={s.courier.another} onPress={() => setKind(undefined)} />
      </Screen>
    );
  }

  const quote = quotes && (express ? quotes.express : quotes.standard);
  const tier = quote?.parcel_tier;
  const sizes: { v: ParcelSize; hint: string }[] = [
    { v: 'small', hint: `${s.smallHint} · ≤ 5 kg` }, { v: 'medium', hint: `${s.mediumHint} · ≤ 15 kg` }, { v: 'large', hint: `${s.largeHint} · ≤ 30 kg` },
  ];

  return (
    <Screen key={step} footer={step === 'review' && quote ? (
      <>
        <PayLine onReady={setCardReady} />
        {agreed ? null : <Text style={{ color: colors.muted, fontSize: 13 }}>{s.send.needDeclare}</Text>}
        {error ? <Banner tone="danger" text={error} /> : null}
        {duplicate ? (
          <>
            <Banner tone="warn" text={s.send.duplicate} />
            <Button title={s.send.duplicateYes} onPress={() => { void confirm(true); }} loading={busy} disabled={!ready.review} />
          </>
        ) : <Button title={s.send.confirm(money(quote.estimate.total_cents, locale))} onPress={() => { void confirm(); }} loading={busy} disabled={!ready.review} />}
      </>
    ) : (
      <>
        {error ? <Banner tone="danger" text={error} /> : null}
        <Button title={s.send.next} onPress={() => { void next(); }} loading={busy} disabled={!ready[step]} />
      </>
    )}>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable onPress={back} disabled={busy} accessibilityRole="button" accessibilityLabel={s.goBack} hitSlop={8}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
          <Ionicons name="arrow-back" size={24} color={colors.ink} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13, color: colors.muted }}>{title} · {s.send.step(STEPS.indexOf(step) + 1, STEPS.length)}</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{s.send.titles[step]}</Text>
          </View>
        </Pressable>
        <Pressable onPress={startOver} disabled={busy} accessibilityRole="button" hitSlop={8} style={{ paddingVertical: 8 }}>
          <Text style={{ color: colors.danger, fontWeight: '600' }}>✕ {s.send.startOver}</Text>
        </Pressable>
      </View>

      {step === 'route' ? (
        <Card>
          {/* Coming back with both addresses filled: don't open the keyboard again. */}
          <TripPlanner key={resets} blank={blank} here={from && to ? undefined : kind === 'send' ? 'from' : 'to'} from={from} to={to} onFrom={chooseFrom} onTo={chooseTo} />
        </Card>
      ) : null}

      {step === 'stops' && from && to ? (
        <>
          <DeliveryStop end="pickup" at={from} onMove={setFrom} value={pickup} onChange={setPickup} />
          <DeliveryStop end="dropoff" at={to} onMove={setTo} value={dropoff} onChange={setDropoff} ifAbsent={ifAbsent} onIfAbsent={setIfAbsent} />
        </>
      ) : null}

      {step === 'parcel' ? (
        <Card style={{ gap: 12 }}>
          <Field label={s.handover.contentsAsk} placeholder={s.handover.contentsHint} value={contents} onChangeText={setContents} maxLength={200} />
          <Label>{s.size}</Label>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {sizes.map((x) => <View key={x.v} style={{ width: '31.5%' }}><Chip label={sizeLabel[x.v]} hint={x.hint} selected={size === x.v} onPress={() => setSize(x.v)} /></View>)}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15 }}>{s.label.boxes}</Text>
              <Text style={{ fontSize: 13, color: colors.muted }}>{s.label.boxesHint(maxBoxes(size))}</Text>
            </View>
            <Stepper icon="remove" label={`${s.label.boxes} −`} disabled={boxes <= 1} onPress={() => setBoxes(boxes - 1)} />
            <Text style={{ fontSize: 20, fontWeight: '800', minWidth: 24, textAlign: 'center' }}>{boxes}</Text>
            <Stepper icon="add" label={`${s.label.boxes} +`} disabled={boxes >= maxBoxes(size)} onPress={() => setBoxes(boxes + 1)} />
          </View>
          <Field label={boxes > 1 ? s.label.totalWeight : s.weight} value={weight} onChangeText={setWeight} keyboardType="decimal-pad"
            error={weight && !weightOk ? `${s.errors.pattern} (≤ ${MAX_KG} kg)` : undefined} />
        </Card>
      ) : null}

      {step === 'review' && from && to && quotes ? (
        <>
          {tier?.upgraded ? <Banner tone="warn" text={`${s.tierBy} ${sizeLabel[tier.tier]}${tier.heavy ? ` · ${s.heavy}` : ''}`} /> : null}
          <DeliveryReview from={from} to={to} pickup={pickup} dropoff={dropoff} proof={proof}
            parcel={{ summary: `${s.label.count(boxes)} · ${sizeLabel[size]} · ${weight} kg`, contents: contents.trim() }}
            quotes={quotes} express={express} onExpress={(v) => { setExpress(v); setDuplicate(false); }} onEdit={setStep} agreed={agreed} onAgree={setAgreed} />
          <PromoField service="parcel" quote={quote} promo={promo} onChange={setPromo} />
        </>
      ) : null}
    </Screen>
  );
}

function Stepper({ icon, label, disabled, onPress }: { icon: 'add' | 'remove'; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.line, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1 }}>
      <Ionicons name={icon} size={22} color={colors.ink} />
    </Pressable>
  );
}
