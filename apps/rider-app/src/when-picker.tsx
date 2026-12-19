import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import type { Locale, Strings } from '@transpo/client';

const MIN = 60_000;
const DAY = 86_400_000;

/** How many days ahead the day chips go (the server still checks the market's own limit). */
const DAYS_AHEAD = 7;

/**
 * Pickup or arrival time for a booked ride, in three taps at most: a day chip (Today, Tomorrow,
 * then the week), an hour chip, then the minutes (:00 :15 :30 :45). Only times from the first
 * bookable slot are offered. Plain chips: no native picker module needed.
 */
export function WhenPicker({ value, onChange, s, locale }: { value: Date; onChange: (d: Date) => void; s: Strings; locale: Locale }) {
  const tag = locale === 'fr' ? 'fr-CA' : 'en-CA';
  const earliest = firstSlot();
  const today = startOfDay(new Date());
  const days = Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => new Date(today.getTime() + i * DAY))
    .filter((d) => d.getTime() + DAY > earliest.getTime());
  const dayOf = startOfDay(value);
  const hours = Array.from({ length: 24 }, (_, h) => h)
    .filter((h) => new Date(dayOf.getFullYear(), dayOf.getMonth(), dayOf.getDate(), h, 45).getTime() >= earliest.getTime());

  /** The closest bookable time to day + hour + minute (never before the first slot). */
  const pick = (day: Date, h: number, m: number) => {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    onChange(d.getTime() < earliest.getTime() ? earliestOn(day, earliest) : d);
  };
  const dayLabel = (d: Date, i: number) => {
    const n = Math.round((d.getTime() - today.getTime()) / DAY);
    if (n === 0) return s.whenToday;
    if (n === 1) return s.whenTomorrow;
    return d.toLocaleDateString(tag, { weekday: 'short', day: 'numeric' }) || String(i);
  };
  const hourLabel = (h: number) => (locale === 'fr' ? `${h} h` : `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`);
  const summary = value.toLocaleString(tag, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityLiveRegion="polite" style={{ fontSize: 16, fontWeight: '800', color: colors.ink }}>{summary}</Text>
      <ChipRow label={s.whenDay}>
        {days.map((d, i) => (
          <Pill key={d.getTime()} text={dayLabel(d, i)} selected={sameDay(d, value)}
            onPress={() => pick(d, value.getHours(), value.getMinutes())} />
        ))}
      </ChipRow>
      <ChipRow label={s.whenTime} scrollTo={hours.indexOf(value.getHours())}>
        {hours.map((h) => (
          <Pill key={h} text={hourLabel(h)} selected={h === value.getHours()} onPress={() => pick(dayOf, h, value.getMinutes())} />
        ))}
      </ChipRow>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {[0, 15, 30, 45].map((m) => {
          const ok = new Date(dayOf.getFullYear(), dayOf.getMonth(), dayOf.getDate(), value.getHours(), m).getTime() >= earliest.getTime();
          return <Pill key={m} grow text={`:${String(m).padStart(2, '0')}`} selected={m === value.getMinutes()} disabled={!ok}
            onPress={() => pick(dayOf, value.getHours(), m)} />;
        })}
      </View>
    </View>
  );
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const sameDay = (a: Date, b: Date) => startOfDay(a).getTime() === startOfDay(b).getTime();
/** The first slot when it falls on that day, else that day at the same time as the first slot. */
function earliestOn(day: Date, earliest: Date): Date {
  return sameDay(day, earliest) || day.getTime() < earliest.getTime() ? earliest
    : new Date(day.getFullYear(), day.getMonth(), day.getDate(), earliest.getHours(), earliest.getMinutes());
}

/** A horizontal, swipeable row of chips; scrolls the selected chip into view. */
function ChipRow({ label, children, scrollTo }: { label: string; children: React.ReactNode; scrollTo?: number }) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    if (scrollTo != null && scrollTo > 1) ref.current?.scrollTo({ x: (scrollTo - 1) * 72, animated: false });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={label}
      contentContainerStyle={{ gap: 6, paddingRight: 8 }}>
      {children}
    </ScrollView>
  );
}

function Pill({ text, selected, onPress, disabled, grow }: { text: string; selected: boolean; onPress: () => void; disabled?: boolean; grow?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected, disabled }}
      style={{ flex: grow ? 1 : undefined, minWidth: 66, height: 38, paddingHorizontal: 12, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
        backgroundColor: selected ? colors.brand : colors.brandSoft, opacity: disabled ? 0.35 : 1 }}>
      <Text style={{ fontSize: 14, fontWeight: '700', color: selected ? '#fff' : colors.brand }}>{text}</Text>
    </Pressable>
  );
}

/** First offered time: the next quarter hour at least `aheadMin` from now. */
export function firstSlot(aheadMin = 75): Date {
  const q = 15 * MIN;
  return new Date(Math.ceil((Date.now() + aheadMin * MIN) / q) * q);
}

export const whenText = (iso: string, locale: Locale) =>
  new Date(iso).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
