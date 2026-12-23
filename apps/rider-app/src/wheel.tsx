import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { colors } from '@transpo/ui';

/** Height of one row, and how many rows show (the middle one is the choice). */
export const ROW = 44;
const SHOWN = 5;
export const WHEEL_HEIGHT = ROW * SHOWN;
const WEB = Platform.OS === 'web';

/**
 * One column of a scroll wheel: spin it, or tap a row. Plain ScrollView with snapping, so no native
 * picker module is needed and it looks the same on iPhone and Android.
 *
 * `onChange` follows the wheel while it turns; `onSettle` comes once it stops, when the parent may
 * correct the choice (a time already past): the wheel then rolls to the corrected `index`.
 */
export function Wheel({ items, index, onChange, onSettle, label, flex = 1, align = 'center' }: {
  items: string[]; index: number; onChange: (i: number) => void; onSettle: () => void; label: string; flex?: number; align?: 'center' | 'flex-end';
}) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  /** The rider's finger (or the spin after it) is moving the wheel: don't roll it from here. */
  const spinning = useRef(false);
  const offset = useRef(-1);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Bumped at each stop, so the wheel lines up again even when `index` did not change. */
  const [stops, setStops] = useState(0);

  const roll = (animated: boolean) => {
    if (Math.abs(offset.current - index * ROW) > 1) ref.current?.scrollTo({ y: index * ROW, animated });
  };
  useEffect(() => { if (!spinning.current && offset.current >= 0) roll(!WEB); }, [index, stops]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(timer.current), []);

  const settle = () => {
    clearTimeout(timer.current);
    if (!spinning.current) return;
    spinning.current = false;
    onSettle();
    setStops((n) => n + 1);
  };
  const settleSoon = (ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(settle, ms); };

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    offset.current = e.nativeEvent.contentOffset.y;
    const i = Math.max(0, Math.min(items.length - 1, Math.round(offset.current / ROW)));
    // Browsers send no drag events: any scroll away from the choice is the rider's.
    if (WEB && Math.abs(offset.current - index * ROW) > 1) spinning.current = true;
    if (!spinning.current) return;
    if (i !== index) onChange(i);
    if (WEB) settleSoon(140);
  }
  function step(by: number) {
    const i = index + by;
    if (i < 0 || i >= items.length) return;
    onChange(i); onSettle();
  }

  return (
    <View style={{ flex, height: WHEEL_HEIGHT }} accessible accessibilityRole="adjustable" accessibilityLabel={label}
      accessibilityValue={{ text: items[index] }} accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}>
      <ScrollView ref={ref} showsVerticalScrollIndicator={false} nestedScrollEnabled scrollEventThrottle={16}
        snapToInterval={ROW} decelerationRate="fast" contentContainerStyle={{ paddingVertical: ROW * ((SHOWN - 1) / 2) }}
        onContentSizeChange={() => { if (offset.current < 0) { offset.current = 0; roll(false); } }}
        onScroll={onScroll}
        onScrollBeginDrag={() => { clearTimeout(timer.current); spinning.current = true; }}
        onScrollEndDrag={() => settleSoon(120)}
        onMomentumScrollBegin={() => clearTimeout(timer.current)}
        onMomentumScrollEnd={settle}>
        {items.map((text, i) => {
          const away = Math.abs(i - index);
          return (
            <Pressable key={text} accessible={false} onPress={() => step(i - index)} style={{ height: ROW, justifyContent: 'center', alignItems: align, paddingHorizontal: 6 }}>
              <Text numberOfLines={1} style={{ fontSize: away ? 19 : 22, fontWeight: away ? '500' : '700', color: away ? colors.muted : colors.ink, opacity: away > 1 ? 0.45 : away ? 0.8 : 1 }}>{text}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
