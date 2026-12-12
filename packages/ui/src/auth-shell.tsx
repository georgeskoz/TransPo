/**
 * The frame of the sign-in and sign-up screens: a dark brand band at the top (clear of the status
 * bar), with the language switch in its corner, and a white sheet with the form that overlaps it.
 */
import React from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { UI_STRINGS } from '@transpo/client';
import { colors, radius, space } from './theme';

/** Navy of the TransPo logo. */
export const NAVY = '#0C162F';

export interface AuthShellProps {
  /** Brand block shown in the band (logo, name, "Powered by TransPo"). White text. */
  hero: React.ReactNode;
  /** Top safe-area inset (useSafeAreaInsets().top in the app). */
  insetTop?: number;
  language?: { value: 'fr' | 'en'; onChange: (v: 'fr' | 'en') => void };
  children: React.ReactNode;
}

export function AuthShell({ hero, insetTop = 0, language, children }: AuthShellProps) {
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: NAVY }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled"
        // Pulling down shows more of the band, never a white gap.
        bounces={false}
      >
        <View style={[st.hero, { paddingTop: insetTop + space(3) }]}>
          <View style={st.decorA} />
          <View style={st.decorB} />
          {language ? (
            <View style={st.langRow}><LanguagePill value={language.value} onChange={language.onChange} /></View>
          ) : null}
          <View style={st.heroBody}>{hero}</View>
        </View>
        <View style={st.sheet}>
          <View style={st.sheetInner}>
            {children}
            {/* Credit at the foot of every sign-in and sign-up screen. */}
            <Text style={st.credit}>{UI_STRINGS[language?.value ?? 'fr'].builtBy}</Text>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** FR | EN switch for the dark band. */
export function LanguagePill({ value, onChange, light = false }: { value: 'fr' | 'en'; onChange: (v: 'fr' | 'en') => void; light?: boolean }) {
  return (
    <View style={[st.pill, light && { backgroundColor: colors.line }]} accessibilityRole="radiogroup">
      {(['fr', 'en'] as const).map((l) => {
        const on = l === value;
        return (
          <Pressable
            key={l} onPress={() => onChange(l)} hitSlop={6}
            accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={l === 'fr' ? 'Français' : 'English'}
            style={[st.pillItem, on && st.pillOn, on && light && { backgroundColor: colors.brand }]}
          >
            <Text style={[st.pillText, light && { color: colors.muted }, on && st.pillTextOn, on && light && { color: '#fff' }]}>{l.toUpperCase()}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Title and subtitle at the top of the sheet. */
export function SheetTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <View style={{ gap: 6, marginBottom: space(1) }}>
      <Text style={st.title} accessibilityRole="header">{title}</Text>
      {sub ? <Text style={st.sub}>{sub}</Text> : null}
    </View>
  );
}

/** A small rounded note (demo code, info) that doesn't shout. */
export function SoftNote({ text, tone = 'info' }: { text: string; tone?: 'info' | 'danger' | 'ok' }) {
  const c = tone === 'danger' ? { bg: colors.dangerSoft, fg: '#991B1B' } : tone === 'ok' ? { bg: '#D1FAE5', fg: '#065F46' } : { bg: '#EEF2FF', fg: '#3730A3' };
  return (
    <View style={[st.note, { backgroundColor: c.bg }]} accessibilityRole={tone === 'danger' ? 'alert' : undefined}>
      <Text style={{ color: c.fg, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

/** A labelled group inside the sheet (no border: the sheet is the card). */
export function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: space(3) }}>
      {title ? <Text style={st.section}>{title}</Text> : null}
      {children}
    </View>
  );
}

const st = StyleSheet.create({
  credit: { marginTop: space(6), textAlign: 'center', fontSize: 12, color: colors.muted },
  hero: { backgroundColor: NAVY, paddingHorizontal: space(5), paddingBottom: space(12), overflow: 'hidden' },
  decorA: { position: 'absolute', width: 260, height: 260, borderRadius: 130, backgroundColor: '#1D4ED8', opacity: 0.18, top: -90, right: -70 },
  decorB: { position: 'absolute', width: 180, height: 180, borderRadius: 90, backgroundColor: '#38BDF8', opacity: 0.08, bottom: -40, left: -60 },
  langRow: { flexDirection: 'row', justifyContent: 'flex-end' },
  heroBody: { marginTop: space(6), alignItems: 'center' },
  sheet: { flexGrow: 1, backgroundColor: colors.card, borderTopLeftRadius: 28, borderTopRightRadius: 28, marginTop: -space(7) },
  sheetInner: { padding: space(6), paddingBottom: space(12), gap: space(5), maxWidth: 560, width: '100%', alignSelf: 'center' },
  pill: { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 999, padding: 3 },
  pillItem: { minWidth: 44, height: 32, borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  pillOn: { backgroundColor: '#fff' },
  pillText: { color: 'rgba(255,255,255,0.8)', fontWeight: '800', fontSize: 13, letterSpacing: 0.5 },
  pillTextOn: { color: NAVY },
  title: { fontSize: 26, fontWeight: '800', color: colors.ink, letterSpacing: -0.3 },
  sub: { fontSize: 16, color: colors.muted, lineHeight: 23 },
  note: { borderRadius: radius - 2, paddingVertical: space(3), paddingHorizontal: space(4) },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingHorizontal: space(4), paddingBottom: space(3), backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.line },
  back: { minHeight: 40, paddingHorizontal: space(3), borderRadius: 999, backgroundColor: colors.brandSoft, justifyContent: 'center' },
  backText: { color: colors.brand, fontSize: 16, fontWeight: '800' },
  barTitle: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.ink },
  section: { fontSize: 13, fontWeight: '800', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.8 },
});

/**
 * Bar at the top of full-screen pages opened over others (legal documents, tracking): clear of the
 * status bar, with a large Back button so there is always a way out.
 */
export function TopBar({ insetTop = 0, backLabel, onBack, title, right }: {
  insetTop?: number; backLabel: string; onBack: () => void; title?: string; right?: React.ReactNode;
}) {
  return (
    <View style={[st.bar, { paddingTop: insetTop + space(2) }]}>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel={backLabel} hitSlop={10} style={({ pressed }) => [st.back, pressed && { opacity: 0.6 }]}>
        <Text style={st.backText}>‹  {backLabel}</Text>
      </Pressable>
      {title ? <Text style={st.barTitle} numberOfLines={1}>{title}</Text> : <View style={{ flex: 1 }} />}
      {right}
    </View>
  );
}
