import { Pressable, Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import type { Locale, Strings } from '@transpo/client';

const MIN = 60_000;
const DAY = 86_400_000;

/** Pickup or arrival time for a booked ride: a day stepper and a time stepper (15-minute steps). No native picker needed. */
export function WhenPicker({ value, onChange, s, locale }: { value: Date; onChange: (d: Date) => void; s: Strings; locale: Locale }) {
  const tag = locale === 'fr' ? 'fr-CA' : 'en-CA';
  const day = value.toLocaleDateString(tag, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = value.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' });
  const step = (ms: number) => onChange(new Date(value.getTime() + ms));
  return (
    <View style={{ gap: 8 }}>
      <Stepper label={s.whenDay} text={day} onMinus={() => step(-DAY)} onPlus={() => step(DAY)} />
      <Stepper label={s.whenTime} text={time} onMinus={() => step(-15 * MIN)} onPlus={() => step(15 * MIN)} />
    </View>
  );
}

function Stepper({ label, text, onMinus, onPlus }: { label: string; text: string; onMinus: () => void; onPlus: () => void }) {
  const btn = (t: string, on: () => void, a11y: string) => (
    <Pressable onPress={on} accessibilityRole="button" accessibilityLabel={`${label} ${a11y}`}
      style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: 22, fontWeight: '800', color: colors.brand }}>{t}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text style={{ color: colors.muted, width: 60 }}>{label}</Text>
      {btn('‹', onMinus, '−')}
      <Text style={{ flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700' }}>{text}</Text>
      {btn('›', onPlus, '+')}
    </View>
  );
}

/** First offered time: the next quarter hour at least `aheadMin` from now. */
export function firstSlot(aheadMin = 75): Date {
  const q = 15 * MIN;
  return new Date(Math.ceil((Date.now() + aheadMin * MIN) / q) * q);
}

export const whenText = (iso: string, locale: Locale) =>
  new Date(iso).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
