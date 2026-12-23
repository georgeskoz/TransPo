import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Segmented, colors } from '@transpo/ui';
import { minutes, type Locale, type Strings } from '@transpo/client';
import { ROW, WHEEL_HEIGHT, Wheel } from './wheel';

const MIN = 60_000;
/** The wheel's minutes go by five. */
const STEP = 5;
/** Days on the wheel, today included (the server still checks the market's own limit, 30 days by default). */
const DAYS = 30;

export type WhenMode = 'pickup' | 'arrive';

interface SheetProps {
  value: Date;
  /** Pickup time or arrival time. Leave `onDone`'s mode aside where only the pickup can move. */
  mode?: WhenMode;
  /** Offer "Arrival time" too. */
  canArrive?: boolean;
  /** Length of the ride when known: gives the drop-off time under the wheel. */
  tripSec?: number;
  doneTitle: string;
  onDone: (at: Date, mode: WhenMode) => void;
  onClose: () => void;
  s: Strings; locale: Locale;
}

/**
 * "Choose a time", full screen: one wheel for the day, the hour and the minutes, with the drop-off
 * time under it. Nothing changes until the button is pressed.
 */
export function WhenSheet({ visible, ...props }: SheetProps & { visible: boolean }) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={props.onClose}>
      {visible ? <Sheet {...props} /> : null}
    </Modal>
  );
}

function Sheet({ value, mode: startMode = 'pickup', canArrive, tripSec, doneTitle, onDone, onClose, s, locale }: SheetProps) {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<WhenMode>(startMode);
  const tag = locale === 'fr' ? 'fr-CA' : 'en-CA';
  const h12 = locale !== 'fr';
  const [today] = useState(() => startOfDay(new Date()));

  /** To arrive at a time, the ride and a margin come before it. */
  const earliest = (m: WhenMode) => firstSlot(m === 'arrive' ? 75 + 30 + Math.ceil((tripSec ?? 0) / 60) : 75);
  const clamp = (d: Date, m: WhenMode) => { const e = earliest(m); return d < e ? e : d; };

  const [at, setAt] = useState(() => clamp(roundUp(value), startMode));
  // Wheels can turn at the same time: each one changes the latest choice, not the last drawn one.
  const latest = useRef(at);
  const set = (d: Date) => { latest.current = d; setAt(d); };
  const change = (p: { day?: number; hour?: number; minute?: number }) => {
    const d = latest.current;
    set(p.day != null ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + p.day, d.getHours(), d.getMinutes())
      : new Date(d.getFullYear(), d.getMonth(), d.getDate(), p.hour ?? d.getHours(), p.minute ?? d.getMinutes()));
  };
  const settle = () => set(clamp(latest.current, mode));

  const dayIndex = Math.round((startOfDay(at).getTime() - today.getTime()) / 86_400_000);
  // A ride already booked further ahead than the wheel goes keeps its day on it.
  const days = Array.from({ length: Math.max(DAYS, dayIndex + 1) }, (_, i) => i === 0 ? s.whenToday : i === 1 ? s.whenTomorrow
    : new Date(today.getFullYear(), today.getMonth(), today.getDate() + i).toLocaleDateString(tag, { weekday: 'short', day: 'numeric', month: 'short' }));
  const hours = h12 ? Array.from({ length: 12 }, (_, i) => String(i || 12)) : Array.from({ length: 24 }, (_, i) => `${i} h`);
  const mins = Array.from({ length: 60 / STEP }, (_, i) => String(i * STEP).padStart(2, '0'));
  const pm = at.getHours() >= 12;

  const dropoff = tripSec != null && mode === 'pickup' ? new Date(at.getTime() + tripSec * 1000) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: '#fff', paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16, paddingHorizontal: 16 }}>
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={s.goBack} hitSlop={8} style={{ width: 44, height: 44, justifyContent: 'center' }}>
        <Ionicons name="arrow-back" size={26} color={colors.ink} />
      </Pressable>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 16 }} bounces={false}>
        <Text accessibilityRole="header" style={{ fontSize: 28, fontWeight: '800', color: colors.ink }}>{s.chooseTime}</Text>
        {canArrive ? (
          <Segmented value={mode} onChange={(m) => { setMode(m); set(clamp(latest.current, m)); }}
            options={[{ value: 'pickup', label: s.whenPickup }, { value: 'arrive', label: s.whenArrive }]} />
        ) : null}
        <View style={{ height: WHEEL_HEIGHT, flexDirection: 'row' }}>
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: (WHEEL_HEIGHT - ROW) / 2, height: ROW, borderRadius: 12, backgroundColor: colors.brandSoft }} />
          <Wheel label={s.whenDay} flex={2.4} align="flex-end" items={days} index={dayIndex} onChange={(day) => change({ day })} onSettle={settle} />
          <Wheel label={s.whenTime} items={hours} index={h12 ? at.getHours() % 12 : at.getHours()}
            onChange={(i) => change({ hour: h12 ? i + (latest.current.getHours() >= 12 ? 12 : 0) : i })} onSettle={settle} />
          <Wheel label={s.whenMinutes} items={mins} index={Math.floor(at.getMinutes() / STEP)} onChange={(i) => change({ minute: i * STEP })} onSettle={settle} />
          {h12 ? (
            <Wheel label={`${s.whenTime} AM/PM`} items={['AM', 'PM']} index={pm ? 1 : 0}
              onChange={(i) => change({ hour: (latest.current.getHours() % 12) + i * 12 })} onSettle={settle} />
          ) : null}
        </View>
        <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: 4 }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink, textAlign: 'center' }}>
            {dropoff ? s.dropoffAround(dropoff.toLocaleTimeString(tag, { hour: 'numeric', minute: '2-digit' })) : whenText(at.toISOString(), locale)}
          </Text>
          {tripSec != null ? <Text style={{ fontSize: 15, color: colors.muted }}>{s.aboutRide(minutes(tripSec))}</Text> : null}
          {mode === 'arrive' ? <Text style={{ fontSize: 15, color: colors.muted, textAlign: 'center' }}>{s.whenArriveHint}</Text> : null}
        </View>
      </ScrollView>
      <View style={{ gap: 12, paddingTop: 12 }}>
        <Text style={{ fontSize: 14, color: colors.muted }}>{s.bookedNote} {s.cancelNoFee}</Text>
        <Button title={doneTitle} onPress={() => onDone(clamp(latest.current, mode), mode)} />
      </View>
    </View>
  );
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const roundUp = (d: Date) => new Date(Math.ceil(d.getTime() / (STEP * MIN)) * STEP * MIN);

/** First offered time: the next five minutes at least `aheadMin` from now. */
export const firstSlot = (aheadMin = 75): Date => roundUp(new Date(Date.now() + aheadMin * MIN));

export const whenText = (iso: string, locale: Locale) =>
  new Date(iso).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
