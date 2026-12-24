/**
 * TransPo UI kit: a small set of React Native components shared by the rider and driver apps.
 * Plain StyleSheet, no extra native dependencies, works on iOS, Android and web.
 */
import React from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';

import { KeyboardScroll } from './keyboard';
import { colors, radius, space } from './theme';

export { colors, radius, space };
export { KeyboardScroll, useKeyboardOverlap, useRevealInput } from './keyboard';

export function Screen({ children, scroll = true, footer }: { children: React.ReactNode; scroll?: boolean;
  /** Stays at the bottom while the content scrolls (the main button of a long page). */
  footer?: React.ReactNode }) {
  const content = <View style={s.screenInner}>{children}</View>;
  const foot = footer ? (
    <View style={{ backgroundColor: colors.card, borderTopWidth: 1, borderColor: colors.line }}>
      <View style={{ padding: space(4), gap: space(2), maxWidth: 640, width: '100%', alignSelf: 'center' }}>{footer}</View>
    </View>
  ) : null;
  if (!scroll) return <View style={s.screen}><View style={{ flex: 1 }}>{content}</View>{foot}</View>;
  return <KeyboardScroll style={s.screen} contentContainerStyle={{ paddingBottom: space(10) }} footer={foot}>{content}</KeyboardScroll>;
}

export function Title({ children, sub }: { children: React.ReactNode; sub?: string }) {
  return (
    <View style={{ marginBottom: space(4) }}>
      <Text style={s.title}>{children}</Text>
      {sub ? <Text style={s.sub}>{sub}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Label({ children }: { children: React.ReactNode }) {
  return <Text style={s.label}>{children}</Text>;
}

/** Sentence-case label for form fields (long regulatory labels read badly in caps). */
export function FieldLabel({ children }: { children: React.ReactNode }) {
  return <Text style={s.fieldLabel}>{children}</Text>;
}

export function Button({
  title, onPress, variant = 'primary', disabled, loading, accessibilityHint,
}: {
  title: string; onPress?: () => void; variant?: 'primary' | 'secondary' | 'danger'; disabled?: boolean; loading?: boolean; accessibilityHint?: string;
}) {
  const bg = variant === 'primary' ? colors.brand : variant === 'danger' ? colors.danger : colors.card;
  const fg = variant === 'secondary' ? colors.brand : '#fff';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!loading }}
      accessibilityHint={accessibilityHint}
      onPress={disabled || loading ? undefined : onPress}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.85 : 1 },
        variant === 'secondary' && { borderWidth: 1.5, borderColor: colors.brand },
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[s.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export interface SegmentOption<T extends string> { value: T; label: string; locked?: boolean; accent?: string }

/** Large segmented control. Locked options show a padlock and call onLockedPress instead. */
export function Segmented<T extends string>({
  options, value, onChange, onLockedPress, compact,
}: { options: SegmentOption<T>[]; value: T; onChange: (v: T) => void; onLockedPress?: (v: T) => void;
  /** Smaller control (36 pt tall) for screens with several choices in a row. */
  compact?: boolean }) {
  return (
    <View style={[s.segment, compact && { padding: 3, gap: 3 }]}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active, disabled: o.locked }}
            onPress={() => (o.locked ? onLockedPress?.(o.value) : onChange(o.value))}
            style={[s.segmentItem, compact && { minHeight: 36 }, active && { backgroundColor: o.accent ?? colors.brand }]}
          >
            <Text style={[s.segmentText, compact && { fontSize: 14 }, active && { color: o.accent === colors.taxi ? colors.ink : '#fff' }, o.locked && { color: colors.muted }]}>
              {o.locked ? '🔒 ' : ''}{o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chip({ label, selected, onPress, hint }: { label: string; selected?: boolean; onPress?: () => void; hint?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[s.chip, selected && { backgroundColor: colors.brandSoft, borderColor: colors.brand }]}
    >
      <Text style={[s.chipText, selected && { color: colors.brand }]}>{label}</Text>
      {hint ? <Text style={s.chipHint}>{hint}</Text> : null}
    </Pressable>
  );
}

export function Field({ label, error, hint, ...input }: TextInputProps & { label: string; error?: string; hint?: string }) {
  return (
    <View style={{ marginBottom: space(3) }}>
      <FieldLabel>{label}</FieldLabel>
      <TextInput
        placeholderTextColor={colors.muted}
        style={[s.input, error ? { borderColor: colors.danger } : null]}
        accessibilityLabel={label}
        {...input}
      />
      {error ? <Text style={s.error}>{error}</Text> : hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={s.row}>
      <Text style={[s.rowLabel, strong && s.strong]}>{label}</Text>
      <Text style={[s.rowValue, strong && s.strong]}>{value}</Text>
    </View>
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: colors.line, marginVertical: space(2) }} />;
}

export function Banner({ text, tone = 'info' }: { text: string; tone?: 'info' | 'warn' | 'danger' }) {
  const bg = tone === 'info' ? colors.brandSoft : tone === 'warn' ? colors.warnSoft : colors.dangerSoft;
  return (
    <View style={[s.banner, { backgroundColor: bg }]} accessibilityRole="alert">
      <Text style={s.bannerText}>{text}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  screenInner: { padding: space(4), gap: space(3), maxWidth: 640, width: '100%', alignSelf: 'center' },
  title: { fontSize: 28, fontWeight: '800', color: colors.ink },
  sub: { fontSize: 15, color: colors.muted, marginTop: 4 },
  card: { backgroundColor: colors.card, borderRadius: radius, padding: space(4), borderWidth: 1, borderColor: colors.line, gap: space(2) },
  label: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  fieldLabel: { fontSize: 15, fontWeight: '600', color: colors.ink, marginBottom: 6 },
  button: { minHeight: 54, borderRadius: radius, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(4) },
  buttonText: { fontSize: 17, fontWeight: '700' },
  segment: { flexDirection: 'row', backgroundColor: colors.line, borderRadius: radius, padding: 4, gap: 4 },
  segmentItem: { flex: 1, minHeight: 46, borderRadius: radius - 4, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  segmentText: { fontSize: 15, fontWeight: '700', color: colors.ink, textAlign: 'center' },
  chip: { borderWidth: 1.5, borderColor: colors.line, borderRadius: radius, paddingVertical: 8, paddingHorizontal: 12, backgroundColor: colors.card },
  chipText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  chipHint: { fontSize: 12, color: colors.muted, marginTop: 2 },
  input: { borderWidth: 1.5, borderColor: colors.line, borderRadius: radius, paddingHorizontal: 14, minHeight: 50, fontSize: 16, color: colors.ink, backgroundColor: colors.card },
  error: { color: colors.danger, fontSize: 13, marginTop: 4 },
  hint: { color: colors.muted, fontSize: 13, marginTop: 4 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 4, gap: 12 },
  rowLabel: { flex: 1, flexShrink: 1, fontSize: 15, color: colors.muted },
  rowValue: { flexShrink: 0, textAlign: 'right', fontSize: 15, color: colors.ink, fontVariant: ['tabular-nums'] },
  strong: { fontSize: 18, fontWeight: '800', color: colors.ink },
  banner: { borderRadius: radius, padding: space(3) },
  bannerText: { fontSize: 14, color: colors.ink },
});

export { SignInScreen, PhoneField, CodeStep, type SignInProps } from './sign-in';
export { DeleteAccount, type DeleteAccountProps } from './delete-account';
export { CompleteAccount, useAccountSetup, type AccountSetup, type CompleteAccountProps } from './sign-up';
export { useLocaleChoice, type LocaleStore } from './locale-choice';
export { AuthShell, LanguagePill, SheetTitle, SoftNote, Section, TopBar, NAVY, type AuthShellProps } from './auth-shell';
export { CodeInput, Checkbox, TextLink, formatPhone, phoneComplete, displayPhone, describeAuthError, useCountdown } from './auth-parts';
export { ContactSettings, type ContactSettingsProps } from './contact-settings';
export { MyRating, RatingPrompt, RatingBadge, ratingText, type RatingPromptProps } from './rating';
export { CancelReasonPicker, type CancelReasonPickerProps } from './cancel-reasons';
export { ReportProblem, type ReportProblemProps } from './report';
export { PersonPhoto } from './person-photo';
