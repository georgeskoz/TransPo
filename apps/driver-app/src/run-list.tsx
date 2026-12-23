import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Banner, Button, Card, colors } from '@transpo/ui';
import type { LiveTrip, RunStop, Strings } from '@transpo/client';

/** The code as written on the boxes, big enough to compare at a glance. */
export function LabelCode({ code, size = 18 }: { code: string; size?: number }) {
  return (
    <View style={{ borderWidth: 2, borderColor: colors.ink, borderRadius: 8, backgroundColor: '#fff', paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' }}>
      <Text style={{ fontSize: size, fontWeight: '900', letterSpacing: 2, color: colors.ink }}>{code}</Text>
    </View>
  );
}

/** Several parcels at once: every stop left, in the order to do them. Tap one to open its card. */
export function RunList({ stops, openId, onOpen, s }: { stops: RunStop[]; openId?: string; onOpen: (tripId: string) => void; s: Strings }) {
  return (
    <Card>
      <Text style={{ fontSize: 18, fontWeight: '800' }}>{s.run.title}</Text>
      {stops.map((x, i) => {
        const t = x.trip, pickup = x.kind === 'pickup';
        const open = t.id === openId;
        return (
          <Pressable key={`${t.id}:${x.kind}`} onPress={() => onOpen(t.id)} accessibilityRole="button" accessibilityState={{ selected: open }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, borderWidth: 2, borderColor: i === 0 ? colors.parcel : 'transparent', backgroundColor: open ? '#ECFDF5' : colors.bg }}>
            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: i === 0 ? colors.parcel : colors.muted, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: '#fff', fontWeight: '800' }}>{i + 1}</Text>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontWeight: '800', color: colors.ink }}>
                {i === 0 ? `${s.run.now} · ` : ''}{pickup ? s.run.pickup : s.run.dropoff} · {s.label.count(t.parcel?.boxes ?? 1)}
              </Text>
              <Text style={{ color: colors.ink }} numberOfLines={2}>{(pickup ? t.pickup_address : t.dropoff_address) ?? '—'}</Text>
              {t.parcel?.is_express ? <Text style={{ color: colors.danger, fontWeight: '800' }}>⚡ {s.run.expressFirst}</Text> : null}
            </View>
            {t.parcel?.label_code ? <LabelCode code={t.parcel.label_code} /> : null}
          </Pressable>
        );
      })}
    </Card>
  );
}

/** At the pickup: the code must be on every box before it goes in the car. */
export function LabelCheck({ trip, checked, onChange, s }: { trip: LiveTrip; checked: boolean; onChange: (v: boolean) => void; s: Strings }) {
  const code = trip.parcel!.label_code!, boxes = trip.parcel!.boxes ?? 1;
  const text = s.run.checkLabel(code, boxes);
  return (
    <Pressable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={text}
      style={{ flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.bg, borderRadius: 12, padding: 12 }}>
      <View style={{ width: 30, height: 30, borderRadius: 8, borderWidth: 2, borderColor: colors.parcel, backgroundColor: checked ? colors.parcel : '#fff', alignItems: 'center', justifyContent: 'center' }}>
        {checked ? <Text style={{ color: '#fff', fontWeight: '900' }}>✓</Text> : null}
      </View>
      <Text style={{ flex: 1, fontSize: 16 }}>{text}</Text>
      <LabelCode code={code} />
    </Pressable>
  );
}

/**
 * At the drop-off with other customers' boxes in the car: the courier taps the code on the box in their
 * hand. The wrong one says whose it is, and the drop-off can't be confirmed.
 */
export function BoxCheck({ trip, aboard, onResult, s }: { trip: LiveTrip; aboard: LiveTrip[]; onResult: (ok: boolean) => void; s: Strings }) {
  const need = trip.parcel!.label_code!, boxes = trip.parcel!.boxes ?? 1;
  const [picked, setPicked] = useState<LiveTrip>();
  useEffect(() => { setPicked(undefined); }, [trip.id]);
  // By code, so the right one isn't always first.
  const list = [...aboard].sort((a, b) => a.parcel!.label_code!.localeCompare(b.parcel!.label_code!));
  const ok = picked?.id === trip.id;
  return (
    <View style={{ backgroundColor: colors.bg, borderRadius: 12, padding: 12, gap: 10 }}>
      <Text style={{ fontSize: 16, fontWeight: '800' }}>{s.run.whichBox}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {list.map((t) => (
          <View key={t.id} style={{ minWidth: '30%', flexGrow: 1 }}>
            <Button variant={picked?.id === t.id ? 'primary' : 'secondary'} title={t.parcel!.label_code!} onPress={() => { setPicked(t); onResult(t.id === trip.id); }} />
          </View>
        ))}
      </View>
      {picked ? (ok ? <Banner text={`✓ ${s.run.right(boxes)}`} />
        : <Banner tone="danger" text={s.run.wrong(picked.parcel!.label_code!, picked.parcel!.recipient_name ?? s.run.someoneElse, need)} />) : null}
    </View>
  );
}
