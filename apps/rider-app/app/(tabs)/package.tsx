import { useEffect, useState } from 'react';
import { Linking, Pressable, Share, Switch, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Chip, Field, Label, Screen, colors } from '@transpo/ui';
import { errorText, maxBoxes, money, type ParcelSize, type Place, type PromoInfo, type ProofRequired, type QuoteResponse, type Trip } from '@transpo/client';
import { CourierHome, type CourierStart } from '@/src/courier-home';
import { useApp } from '@/src/app-context';
import { bookTrip } from '@/src/book';
import { BoxLabels } from '@/src/box-labels';
import { TripTracker } from '@/src/trip-tracker';
import { TripPlanner } from '@/src/trip-planner';
import { QuoteSummary } from '@/src/components';
import { PromoField } from '@/src/promo-field';

const PHONE = /^\+?1?[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{4}$/;
const MAX_KG = 50;

export default function PackageScreen() {
  const { s, api, account, addTrip, locale, brandAt } = useApp();
  /** Send or receive, chosen on the courier home; undefined = the home is showing. */
  const [kind, setKind] = useState<CourierStart['kind']>();
  const [from, setFrom] = useState<Place>();
  const [to, setTo] = useState<Place>();
  const [size, setSize] = useState<ParcelSize>('small');
  const [boxes, setBoxes] = useState(1);
  const [weight, setWeight] = useState('1');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pickupNotes, setPickupNotes] = useState('');
  const [dropoffNotes, setDropoffNotes] = useState('');
  const [proof, setProof] = useState<ProofRequired>('pin');
  const [express, setExpress] = useState(false);
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const [booked, setBooked] = useState<Trip>();
  const [trackingUrl, setTrackingUrl] = useState<string>();
  const [error, setError] = useState<string>();
  // Promo code (delivery or taxi+delivery codes): the discount is taken when the delivery is paid in the app.
  const [promo, setPromo] = useState<PromoInfo>();

  const weightKg = Number(weight.replace(',', '.'));
  // Price depends on route, size, weight and express; a change needs a new quote.
  // The brand follows the pickup's market (Pro Taxi in Gatineau, TransPo in Ottawa).
  useEffect(() => { if (from) brandAt(from); }, [from, brandAt]);
  useEffect(() => { setBoxes((n) => Math.min(n, maxBoxes(size))); }, [size]);
  useEffect(() => { setQuote(undefined); setBooked(undefined); }, [from, to, size, weightKg, express]);

  const weightOk = weightKg > 0 && weightKg <= MAX_KG;
  const phoneOk = PHONE.test(phone.trim());
  const ready = !!from && !!to && weightOk && name.trim().length > 1 && phoneOk;
  const tierLabel = (t: ParcelSize) => ({ small: s.small, medium: s.medium, large: s.large })[t];

  /** From the courier home: an empty form, with what the choice already tells us filled in. */
  function start(x: CourierStart) {
    setFrom(undefined); setTo(undefined); setError(undefined); setPromo(undefined); setTrackingUrl(undefined);
    setSize(x.size ?? 'small'); setBoxes(1); setWeight(x.size === 'medium' ? '5' : '1'); setExpress(false); setProof('pin');
    setPickupNotes(x.note ?? ''); setDropoffNotes('');
    // Receiving: the parcel comes to the person ordering.
    setName(x.kind === 'receive' ? account?.full_name ?? '' : ''); setPhone(x.kind === 'receive' ? account?.phone ?? '' : '');
    setKind(x.kind);
  }

  async function getQuote() {
    if (!from || !to) return;
    setBusy(true); setError(undefined);
    try { setQuote(await api.quote({ service_type: 'parcel', pickup: from, dropoff: to, parcel: { size, weight_kg: weightKg, is_express: express } })); }
    catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!from || !to || !quote) return;
    setBusy(true); setError(undefined);
    try {
      const trip = await bookTrip(api, s, {
        service_type: 'parcel', pickup: from, dropoff: to, pickup_address: from.label, dropoff_address: to.label,
        ...(promo ? { promo_code: promo.code } : {}),
        parcel: {
          size, boxes, weight_kg: weightKg, recipient_name: name.trim(), recipient_phone: phone.trim(), is_express: express, proof_required: proof,
          pickup_instructions: pickupNotes.trim() || undefined, dropoff_instructions: dropoffNotes.trim() || undefined,
        },
      });
      setBooked(trip);
      setTrackingUrl(trip.tracking_url);
      addTrip({ ...trip, summary: `📦 ${from.label} → ${to.label}` });
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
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

  const sizes: { v: ParcelSize; label: string; hint: string }[] = [
    { v: 'small', label: s.small, hint: `${s.smallHint} · ≤ 5 kg` },
    { v: 'medium', label: s.medium, hint: `${s.mediumHint} · ≤ 15 kg` },
    { v: 'large', label: s.large, hint: `${s.largeHint} · ≤ 30 kg` },
  ];
  const proofs: { v: ProofRequired; label: string; hint: string }[] = [
    { v: 'pin', label: s.proofPin, hint: s.proofPinHint },
    { v: 'photo', label: s.proofPhoto, hint: s.proofPhotoHint },
    { v: 'pin_or_photo', label: s.proofEither, hint: s.proofEitherHint },
  ];
  const tier = quote?.parcel_tier;
  const surge = quote?.estimate.surge_multiplier ?? 1;

  if (!kind) {
    return (
      <Screen key="home">
        {api.demo ? <Banner text={s.demoMode} /> : null}
        <CourierHome onStart={start} />
      </Screen>
    );
  }

  return (
    <Screen key="form">
      {api.demo ? <Banner text={s.demoMode} /> : null}
      {/* Once booked, no way back by accident: the delivery PIN is only shown here. */}
      <Pressable disabled={!!booked} onPress={() => setKind(undefined)} accessibilityRole="button" accessibilityLabel={s.goBack} hitSlop={8}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
        {booked ? null : <Ionicons name="arrow-back" size={24} color={colors.ink} />}
        <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{kind === 'send' ? s.courier.sendTitle : s.courier.receiveTitle}</Text>
      </Pressable>
      <Card>
        <TripPlanner here={kind === 'send' ? 'from' : 'to'} from={from} to={to} onFrom={setFrom} onTo={setTo} onReset={() => { setFrom(undefined); setTo(undefined); setError(undefined); }} />
      </Card>

      <Card>
        <Label>{s.size}</Label>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {sizes.map((x) => <View key={x.v} style={{ width: '31.5%' }}><Chip label={x.label} hint={x.hint} selected={size === x.v} onPress={() => setSize(x.v)} /></View>)}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15 }}>{s.label.boxes}</Text>
            <Text style={{ fontSize: 13, color: colors.muted }}>{s.label.boxesHint(maxBoxes(size))}</Text>
          </View>
          {/* Once booked, the count is on the labels: no change here. */}
          <Stepper icon="remove" label={`${s.label.boxes} −`} disabled={!!booked || boxes <= 1} onPress={() => setBoxes(boxes - 1)} />
          <Text style={{ fontSize: 20, fontWeight: '800', minWidth: 24, textAlign: 'center' }}>{boxes}</Text>
          <Stepper icon="add" label={`${s.label.boxes} +`} disabled={!!booked || boxes >= maxBoxes(size)} onPress={() => setBoxes(boxes + 1)} />
        </View>
        <Field label={boxes > 1 ? s.label.totalWeight : s.weight} value={weight} onChangeText={setWeight} keyboardType="decimal-pad"
          error={weight && !weightOk ? `${s.errors.pattern} (≤ ${MAX_KG} kg)` : undefined} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={{ fontSize: 15 }}>{s.express}</Text>
            <Text style={{ fontSize: 13, color: colors.muted }}>{s.expressHint}</Text>
          </View>
          <Switch value={express} onValueChange={setExpress} accessibilityLabel={s.express} accessibilityHint={s.expressHint} />
        </View>
      </Card>

      <Card>
        <Field label={s.pickupInstructions} placeholder={s.pickupInstructionsHint} value={pickupNotes} onChangeText={setPickupNotes} multiline maxLength={500} />
        <Field label={s.recipient} value={name} onChangeText={setName} autoComplete="name" />
        <Field label={s.recipientPhone} value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel"
          error={phone && !phoneOk ? s.errors.pattern : undefined} />
        <Field label={s.dropoffInstructions} placeholder={s.dropoffInstructionsHint} value={dropoffNotes} onChangeText={setDropoffNotes} multiline maxLength={500} />
        <Label>{s.proofTitle}</Label>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {proofs.map((x) => <View key={x.v} style={{ width: '31.5%' }}><Chip label={x.label} hint={x.hint} selected={proof === x.v} onPress={() => setProof(x.v)} /></View>)}
        </View>
      </Card>

      {error ? <Banner tone="danger" text={error} /> : null}
      {tier?.upgraded ? <Banner tone="warn" text={`${s.tierBy} ${tierLabel(tier.tier)}${tier.heavy ? ` · ${s.heavy}` : ''}`} /> : null}
      {surge > 1 ? <Banner tone="warn" text={`${s.busyPricing}${surge.toFixed(1)}`} /> : null}
      {quote ? <QuoteSummary q={quote} /> : null}
      {quote && !booked ? <Banner text={`🕑 ${express ? s.timing.express : s.timing.standard}`} /> : null}
      {from && to && !booked ? <PromoField service="parcel" quote={quote} promo={promo} onChange={setPromo} /> : null}

      {booked ? (
        <Card>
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
        </Card>
      ) : null}
      {booked ? <TripTracker id={booked.id} /> : null}

      {!quote ? (
        <Button title={s.getQuote} onPress={getQuote} disabled={!ready} loading={busy} />
      ) : !booked ? (
        <Button title={s.confirmPackage} onPress={confirm} loading={busy} />
      ) : (
        <Button variant="secondary" title={s.courier.another} onPress={() => setKind(undefined)} />
      )}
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
