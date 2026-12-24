/**
 * Keeps what is being typed, and the buttons under it, above the keyboard, on iOS and Android.
 *
 * React Native's KeyboardAvoidingView needs the exact height of whatever is above it (header, status bar)
 * and doesn't scroll to the field. Here the view is measured where it really is in the window, so the
 * same code works under a header, over a tab bar, with a button bar at the bottom and in the map's sheet.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dimensions, Keyboard, Platform, ScrollView, View,
  type FocusEvent, type KeyboardEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { keyboardOverlap, revealDelta } from './keyboard-math';

type Measurable = { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void };

/** Top edge of the keyboard; iOS reports 0 with "Prefer Cross-Fade Transitions" on, so use its height then. */
const topOf = (k: { screenY: number; height: number }) => (k.screenY > 0 ? k.screenY : k.height > 0 ? Dimensions.get('window').height - k.height : null);

/**
 * Points of the view covered by the keyboard: use it as the view's bottom padding. The view's own bottom
 * edge must not move with it. Pass `onLayout` to the view (a page opened while the keyboard is up).
 */
export function useKeyboardOverlap(ref: React.RefObject<React.ComponentRef<typeof View> | null>) {
  const [overlap, setOverlap] = useState(0);
  const top = useRef<number | null>(null);
  const measure = useCallback(() => {
    if (top.current == null) { setOverlap(0); return; }
    ref.current?.measureInWindow((_x, y, _w, h) => {
      if (top.current != null) setOverlap(keyboardOverlap(y + h, top.current));
    });
  }, [ref]);
  useEffect(() => {
    // Not on web: the browser scrolls to the field by itself.
    if (Platform.OS === 'web') return;
    const ios = Platform.OS === 'ios';
    const now = Keyboard.metrics();
    if (now) { top.current = topOf(now); measure(); }
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e: KeyboardEvent) => {
      top.current = topOf(e.endCoordinates);
      if (ios) Keyboard.scheduleLayoutAnimation(e);
      measure();
    });
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', (e: KeyboardEvent) => {
      top.current = null;
      if (ios) Keyboard.scheduleLayoutAnimation(e);
      measure();
    });
    return () => { show.remove(); hide.remove(); };
  }, [measure]);
  return { overlap, onLayout: measure };
}

/** Props for a ScrollView that scrolls to the field being typed in once the keyboard (`overlap`) is up. */
export function useRevealInput(overlap: number) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const y = useRef(0);
  const field = useRef<Measurable | null>(null);
  const reveal = useCallback(() => {
    const view = ref.current?.getNativeScrollRef() as Measurable | null | undefined;
    if (!view || !field.current) return;
    view.measureInWindow((_x, top, _w, h) => {
      field.current?.measureInWindow((_fx, fTop, _fw, fh) => {
        const d = revealDelta({ top, bottom: top + h }, { top: fTop, bottom: fTop + fh });
        if (d) ref.current?.scrollTo({ y: Math.max(0, y.current + d), animated: true });
      });
    });
  }, []);
  // After the padding is laid out; and again when another field is tapped with the keyboard already up.
  useEffect(() => {
    if (!overlap) return;
    const f = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(f);
  }, [overlap, reveal]);
  const up = overlap > 0;
  return {
    ref,
    scrollEventThrottle: 16,
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => { y.current = e.nativeEvent.contentOffset.y; },
    // Focus and blur events bubble up from the fields inside.
    onFocus: (e: FocusEvent) => { field.current = e.target as unknown as Measurable; if (up) requestAnimationFrame(reveal); },
    onBlur: () => { field.current = null; },
  };
}

/** A scrolling page that shrinks above the keyboard and shows the field being typed in. `footer` stays under it. */
export function KeyboardScroll({ style, footer, children, ...props }: Omit<ScrollViewProps, 'style'> & { style?: StyleProp<ViewStyle>; footer?: React.ReactNode }) {
  const box = useRef<React.ComponentRef<typeof View>>(null);
  const { overlap, onLayout } = useKeyboardOverlap(box);
  const reveal = useRevealInput(overlap);
  return (
    <View ref={box} onLayout={onLayout} style={[style, { paddingBottom: overlap }]}>
      <ScrollView {...reveal} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" {...props}>{children}</ScrollView>
      {footer}
    </View>
  );
}
