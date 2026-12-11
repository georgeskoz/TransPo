/** Building blocks of the sign-in and sign-up screens: code boxes, countdown, phone formatting, errors, links. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, errorText, type Strings } from '@transpo/client';
import { colors, radius } from './theme';

/** "8195550101" -> "819 555-0101" while typing. Numbers starting with + are left as typed. */
export function formatPhone(input: string): string {
  if (input.trim().startsWith('+')) return input;
  let d = input.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  d = d.slice(0, 10);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)} ${d.slice(3)}`;
  return `${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}`;
}

/** True once the number has enough digits to send (10 digits, or an international + number). */
export function phoneComplete(input: string): boolean {
  const d = input.replace(/\D/g, '');
  return input.trim().startsWith('+') ? d.length >= 8 : d.length === 10 || (d.length === 11 && d.startsWith('1'));
}

/** "+1 819 555-0101" for display. */
export function displayPhone(input: string): string {
  return input.trim().startsWith('+') ? input.trim() : `+1 ${formatPhone(input)}`;
}

export function emailLooksValid(e: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
}

/** Seconds left until `until` (epoch ms), ticking every second. 0 when past or unset. */
export function useCountdown(until: number | undefined): number {
  const left = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);
  const [n, setN] = useState(left);
  useEffect(() => {
    setN(left());
    if (!until) return;
    const id = setInterval(() => {
      const v = left();
      setN(v);
      if (v <= 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);
  return n;
}

export interface AuthErrorInfo {
  text: string;
  /** Seconds to wait before another code can be sent (rate limits). */
  retryAfter?: number;
  /** The code can't be used anymore: ask for a new one. */
  codeDead?: boolean;
}

/** Turns an API error into a clear sentence in the person's language. */
export function describeAuthError(e: unknown, s: Strings): AuthErrorInfo {
  const errors = s.authErrors as Record<string, string>;
  if (!(e instanceof ApiError)) return { text: errors.network };
  const body = e.body ?? {};
  const retry = typeof body.retry_after === 'number' ? body.retry_after : undefined;
  switch (e.code) {
    case 'wrong_code': {
      const left = typeof body.attempts_left === 'number' ? body.attempts_left : undefined;
      if (left === 0) return { text: s.auth.noMoreAttempts, codeDead: true };
      return { text: left !== undefined ? s.auth.attemptsLeft(left) : errors.wrong_code };
    }
    case 'code_expired': return { text: errors.code_expired, codeDead: true };
    case 'resend_too_soon': return { text: s.auth.waitSeconds(retry ?? 30), retryAfter: retry };
    case 'too_many_codes': return { text: s.auth.tooManyCodes(Math.max(1, Math.ceil((retry ?? 900) / 60))), retryAfter: retry };
    default: return { text: errors[e.code] ?? (e.status >= 500 ? errors.network : errorText(e, s.lang)) };
  }
}

/** A text button for secondary actions ("Change number", "Read"). Large touch area. */
export function TextLink({ title, onPress, disabled, align = 'center' }: { title: string; onPress?: () => void; disabled?: boolean; align?: 'center' | 'left' }) {
  return (
    <Pressable
      accessibilityRole="link" accessibilityState={{ disabled: !!disabled }}
      onPress={disabled ? undefined : onPress} hitSlop={8}
      style={({ pressed }) => [{ minHeight: 44, justifyContent: 'center', alignSelf: align === 'center' ? 'center' : 'flex-start', opacity: disabled ? 0.45 : pressed ? 0.6 : 1 }]}
    >
      <Text style={{ color: colors.brand, fontSize: 15, fontWeight: '700', textAlign: align }}>{title}</Text>
    </Pressable>
  );
}

/** Six boxes over one hidden input: autofill from SMS works, paste works, and it reads as one field to screen readers. */
export function CodeInput({ value, onChange, onComplete, label, error, autoFocus = true, editable = true }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; label: string; error?: boolean; autoFocus?: boolean; editable?: boolean;
}) {
  const ref = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  const set = (raw: string) => {
    const v = raw.replace(/\D/g, '').slice(0, 6);
    onChange(v);
    if (v.length === 6 && v !== value) onComplete?.(v);
  };
  return (
    <Pressable onPress={() => ref.current?.focus()} accessible={false}>
      <View style={st.boxes}>
        {Array.from({ length: 6 }, (_, i) => {
          const active = focused && (i === value.length || (i === 5 && value.length === 6));
          return (
            <View key={i} style={[st.box, !!value[i] && st.boxFilled, active && st.boxActive, error && st.boxError]}>
              <Text style={st.digit}>{value[i] ?? ''}</Text>
            </View>
          );
        })}
      </View>
      <TextInput
        ref={ref} value={value} onChangeText={set} editable={editable}
        keyboardType="number-pad" inputMode="numeric" autoComplete="sms-otp" textContentType="oneTimeCode" maxLength={6}
        autoFocus={autoFocus} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        accessibilityLabel={label} caretHidden selectionColor="transparent"
        style={st.hidden}
      />
    </Pressable>
  );
}

/** A tickable box with a label and an optional "Read" link beside it. */
export function Checkbox({ checked, onChange, label, linkTitle, onLink }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; linkTitle?: string; onLink?: () => void;
}) {
  return (
    <View style={st.checkRow}>
      <Pressable
        accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={label}
        onPress={() => onChange(!checked)} hitSlop={6}
        style={{ flexDirection: 'row', flex: 1, gap: 12, alignItems: 'flex-start', minHeight: 44, paddingVertical: 4 }}
      >
        <View style={[st.check, checked && st.checkOn]}>{checked ? <Text style={st.tick}>✓</Text> : null}</View>
        <Text style={st.checkLabel}>{label}</Text>
      </Pressable>
      {linkTitle && onLink ? <TextLink title={linkTitle} onPress={onLink} /> : null}
    </View>
  );
}

const st = StyleSheet.create({
  boxes: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  box: {
    flex: 1, maxWidth: 58, aspectRatio: 0.84, minHeight: 54, borderWidth: 2, borderColor: colors.line, borderRadius: radius,
    backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center',
  },
  boxFilled: { borderColor: '#C7D2FE', backgroundColor: colors.card },
  boxActive: { borderColor: colors.brand, backgroundColor: colors.card },
  boxError: { borderColor: colors.danger, backgroundColor: '#FEF2F2' },
  digit: { fontSize: 28, fontWeight: '800', color: colors.ink, fontVariant: ['tabular-nums'] },
  // Covers the boxes so a tap lands in the input; invisible but still focusable and autofillable.
  hidden: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.011, color: 'transparent', fontSize: 16 },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  check: { width: 26, height: 26, borderRadius: 7, borderWidth: 2, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center', marginTop: 1, backgroundColor: colors.card },
  checkOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  tick: { color: '#fff', fontWeight: '900', fontSize: 15 },
  checkLabel: { flex: 1, fontSize: 15, color: colors.ink, lineHeight: 21 },
});
