import { useEffect, useState } from 'react';
import { Image, Linking, Pressable, Text, View } from 'react-native';
import { Banner, Button, Field, Row, colors } from '@transpo/ui';
import { errorText, type DeliveryProof, type LiveTrip } from '@transpo/client';
import { BoxLabels } from './box-labels';
import { useApp } from './app-context';

/**
 * Before the pickup: the package's details, what is inside, and the sender's declaration that nothing
 * in it is prohibited. The courier sees the answer on their screen and photographs the package.
 */
export function ParcelHandover({ trip }: { trip: LiveTrip }) {
  const { s, api, account, locale } = useApp();
  const h = s.handover;
  const [contents, setContents] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [labelled, setLabelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const p = trip.parcel!;
  // "Receive a package": the customer is the recipient, and someone else hands it over at the pickup.
  const receiving = !!p.recipient_name && p.recipient_name.trim() === account?.full_name?.trim();
  const confirmed = !!p.sender_confirmed_at;

  async function confirm() {
    setBusy(true); setError(undefined);
    // The confirmation comes back on the live feed like any other change to the trip.
    try { await api.confirmParcel(trip.id, contents.trim()); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  return (
    <View style={{ backgroundColor: colors.bg, borderRadius: 12, padding: 12, gap: 10 }}>
      <Text style={{ fontSize: 18, fontWeight: '800' }}>📦 {receiving ? h.readyOther : trip.status === 'arrived' ? h.giveNow : h.ready}</Text>
      {confirmed ? <Banner text={`✓ ${receiving ? h.confirmedOther : h.confirmed}`} /> : <Text>{receiving ? h.introOther : h.intro}</Text>}
      <View>
        <Row label={s.size} value={{ small: s.small, medium: s.medium, large: s.large }[p.size]} />
        {p.weight_kg ? <Row label={h.weight} value={`${p.weight_kg.toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA')} kg`} /> : null}
        {p.recipient_name ? <Row label={s.recipient} value={p.recipient_name} /> : null}
        {trip.dropoff_address ? <Row label={s.to} value={trip.dropoff_address} /> : null}
        {confirmed && p.contents ? <Row strong label={h.contents} value={p.contents} /> : null}
      </View>
      {p.label_code ? <BoxLabels code={p.label_code} boxes={p.boxes ?? 1} other={receiving} /> : null}
      {confirmed ? null : (
        <>
          <Field label={h.contentsAsk} placeholder={h.contentsHint} value={contents} onChangeText={setContents} maxLength={200} />
          {p.label_code ? <Check on={labelled} onChange={setLabelled} text={receiving ? s.label.wroteOther : s.label.wrote} /> : null}
          <Check on={agreed} onChange={setAgreed} text={h.declare} />
          {error ? <Banner tone="danger" text={error} /> : null}
          <Button title={h.confirm} onPress={() => { void confirm(); }} loading={busy} disabled={!agreed || (!!p.label_code && !labelled) || contents.trim().length < 2} />
        </>
      )}
    </View>
  );
}

function Check({ on, onChange, text }: { on: boolean; onChange: (v: boolean) => void; text: string }) {
  return (
    <Pressable onPress={() => onChange(!on)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={text}
      style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <View style={{ width: 26, height: 26, borderRadius: 6, borderWidth: 2, borderColor: colors.brand, backgroundColor: on ? colors.brand : '#fff', alignItems: 'center', justifyContent: 'center' }}>
        {on ? <Text style={{ color: '#fff', fontWeight: '900' }}>✓</Text> : null}
      </View>
      <Text style={{ flex: 1 }}>{text}</Text>
    </Pressable>
  );
}

/** After the pickup: "Pickup confirmed" then "Drop-off confirmed", each with its time and photo. */
export function ParcelConfirmations({ tripId }: { tripId: string }) {
  const { s, api, locale } = useApp();
  const h = s.handover;
  const [proof, setProof] = useState<DeliveryProof>();
  useEffect(() => { api.deliveryProof(tripId).then(setProof).catch(() => undefined); }, [api, tripId]);
  if (!proof) return null;
  return (
    <View style={{ gap: 10 }}>
      {proof.picked_up_at ? <Confirmation title={h.pickupDone} at={proof.picked_up_at} photo={proof.pickup_photo_url} photoLabel={h.pickupPhoto} locale={locale} /> : null}
      {proof.delivered_at ? (
        <Confirmation title={`${h.dropoffDone} · ${proof.method === 'photo' ? s.podPhoto : s.podPin}`} at={proof.delivered_at} photo={proof.photo_url} photoLabel={h.dropoffPhoto} locale={locale} />
      ) : null}
    </View>
  );
}

function Confirmation({ title, at, photo, photoLabel, locale }: { title: string; at: string; photo?: string | null; photoLabel: string; locale: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: '800', color: colors.parcel }}>✓ {title}</Text>
        <Text style={{ color: colors.muted }}>{new Date(at).toLocaleTimeString(locale === 'fr' ? 'fr-CA' : 'en-CA', { hour: '2-digit', minute: '2-digit' })}</Text>
      </View>
      {photo ? (
        <Pressable onPress={() => { void Linking.openURL(photo); }} accessibilityRole="imagebutton" accessibilityLabel={photoLabel}>
          <Image source={{ uri: photo }} style={{ width: 84, height: 64, borderRadius: 8, backgroundColor: colors.line }} />
        </Pressable>
      ) : null}
    </View>
  );
}
