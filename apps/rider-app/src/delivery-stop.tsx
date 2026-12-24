import { useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Card, Chip, Field, FieldLabel, colors } from '@transpo/ui';
import { toPlace, type ParcelPlace, type ParcelSpot, type Place, type ProofRequired, type Strings } from '@transpo/client';
import { useApp } from './app-context';
import { MapPreview } from './map';

/** One end of a delivery as filled in on the "Pickup and drop-off" step. */
export interface StopForm { /** Not asked for: the customer may leave it out. */ place?: ParcelPlace; unit: string; name: string; phone: string; spot: ParcelSpot; notes: string }
export const emptyStop = (over: Partial<StopForm> = {}): StopForm => ({ unit: '', name: '', phone: '', spot: 'door', notes: '', ...over });

const PHONE = /^\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}$/;
export const phoneOk = (p: string) => PHONE.test(p.trim());
export const stopReady = (x: StopForm) => x.name.trim().length > 1 && phoneOk(x.phone);

/** How the drop-off is proven follows from where it happens: a PIN in person, a photo when left at the door. */
export const proofFor = (x: StopForm, ifAbsent: boolean): ProofRequired => (x.spot === 'leave' ? 'photo' : x.spot === 'door' && ifAbsent ? 'pin_or_photo' : 'pin');
export const proofNote = (p: ProofRequired, s: Strings) => (p === 'photo' ? s.send.photoNote : p === 'pin' ? s.send.pinNote : s.send.eitherNote);

const PLACES: ParcelPlace[] = ['house', 'apartment', 'office', 'hotel', 'other'];

/** Who the courier meets, what kind of place it is, where the hand-over happens, and the exact spot on the map. */
export function DeliveryStop({ end, at, onMove, value, onChange, ifAbsent, onIfAbsent }: {
  end: 'pickup' | 'dropoff'; at: Place; onMove: (p: Place) => void;
  value: StopForm; onChange: (x: StopForm) => void;
  /** Drop-off at the door: may be left there when nobody answers. */
  ifAbsent?: boolean; onIfAbsent?: (v: boolean) => void;
}) {
  const { s } = useApp();
  const t = s.send;
  const [map, setMap] = useState(false);
  const [error, setError] = useState<string>();
  const set = (over: Partial<StopForm>) => onChange({ ...value, ...over });
  const pickup = end === 'pickup';
  const spots: ParcelSpot[] = pickup ? ['curb', 'door'] : ['curb', 'door', 'leave'];

  // The address the customer chose stays; only the point the courier drives to moves.
  function move(p: { lat: number; lng: number }) {
    const next = toPlace({ ...p, label: at.label, address: at.address });
    if (!next) { setError(s.outsideArea); return; }
    setError(undefined); onMove(next);
  }

  return (
    <Card style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: pickup ? colors.brand : colors.parcel, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: '#fff', fontWeight: '800' }}>{pickup ? 'A' : 'B'}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '800', color: colors.ink }}>{pickup ? t.pickup : t.dropoff}</Text>
          <Text style={{ color: colors.muted }}>{at.label}</Text>
        </View>
      </View>
      <Pressable onPress={() => setMap(!map)} accessibilityRole="button" accessibilityState={{ expanded: map }} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ionicons name={map ? 'close' : 'location-outline'} size={18} color={colors.brand} />
        <Text style={{ color: colors.brand, fontWeight: '600' }}>{map ? t.adjustDone : t.adjust}</Text>
      </Pressable>
      {map ? <MapPreview pickup={pickup ? at : undefined} dropoff={pickup ? undefined : at} onTap={move} hint={t.adjustHint} height={260} /> : null}
      {error ? <Banner tone="warn" text={error} /> : null}

      <View>
        <FieldLabel>{t.place}</FieldLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {PLACES.map((p) => <Chip key={p} label={t.places[p]} selected={value.place === p} onPress={() => set({ place: value.place === p ? undefined : p })} />)}
        </View>
      </View>
      <Field label={t.units[value.place ?? 'other']} value={value.unit} onChangeText={(unit) => set({ unit })} maxLength={120} />

      <View>
        <Field label={pickup ? t.contact : s.recipient} value={value.name} onChangeText={(name) => set({ name })} autoComplete="name" maxLength={120} />
        <Field label={pickup ? t.contactPhone : s.recipientPhone} value={value.phone} onChangeText={(phone) => set({ phone })} keyboardType="phone-pad" autoComplete="tel" maxLength={30}
          error={value.phone.trim() && !phoneOk(value.phone) ? t.phoneInvalid : undefined} hint={pickup ? t.contactHint : t.recipientHint} />
      </View>

      <View>
        <FieldLabel>{t.where}</FieldLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {spots.map((p) => <Chip key={p} label={t.spots[p]} selected={value.spot === p} onPress={() => set({ spot: p })} />)}
        </View>
      </View>
      {!pickup && value.spot === 'door' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={{ flex: 1, fontSize: 15 }}>{t.ifAbsent}</Text>
          <Switch value={!!ifAbsent} onValueChange={onIfAbsent} accessibilityLabel={t.ifAbsent} />
        </View>
      ) : null}
      {pickup ? null : <Text style={{ color: colors.muted, fontSize: 13 }}>{proofNote(proofFor(value, !!ifAbsent), s)}</Text>}
      <Field label={pickup ? s.pickupInstructions : s.dropoffInstructions} placeholder={pickup ? s.pickupInstructionsHint : s.dropoffInstructionsHint}
        value={value.notes} onChangeText={(notes) => set({ notes })} multiline maxLength={500} />
    </Card>
  );
}
