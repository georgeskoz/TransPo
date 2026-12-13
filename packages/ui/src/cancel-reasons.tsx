import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors } from './theme';
import { Banner, Button, Field, Label } from './index';

export interface CancelReasonPickerProps<T extends string> {
  title: string;
  reasons: { code: T; label: string }[];
  /** Shown under the list, e.g. "No cancellation fee" or what happens to the trip. */
  hint?: (code: T | undefined) => string | undefined;
  /** Note label for "other" (note required) and for the other reasons (note optional). */
  noteLabel: string;
  noteOptionalLabel: string;
  confirmLabel: string;
  keepLabel: string;
  pickReasonText: string;
  noteNeededText: string;
  busy?: boolean;
  error?: string;
  onConfirm: (code: T, note?: string) => void;
  onKeep: () => void;
}

/**
 * The list of reasons shown before a rider or a driver cancels a trip: one reason, plus a short note
 * when they pick "other" (required) or want to add one.
 */
export function CancelReasonPicker<T extends string>(p: CancelReasonPickerProps<T>) {
  const [code, setCode] = useState<T>();
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string>();
  const other = code === 'other';
  const hint = p.hint?.(code);

  function confirm() {
    if (!code) { setProblem(p.pickReasonText); return; }
    if (other && !note.trim()) { setProblem(p.noteNeededText); return; }
    setProblem(undefined);
    p.onConfirm(code, note.trim() || undefined);
  }

  return (
    <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel={p.title}>
      <Label>{p.title}</Label>
      {p.reasons.map((r) => {
        const on = r.code === code;
        return (
          <Pressable key={r.code} onPress={() => { setCode(r.code); setProblem(undefined); }} accessibilityRole="radio" accessibilityState={{ checked: on }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10,
              borderWidth: on ? 2 : 1, borderColor: on ? colors.brand : colors.line, backgroundColor: colors.card }}>
            <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: on ? colors.brand : colors.muted, alignItems: 'center', justifyContent: 'center' }}>
              {on ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.brand }} /> : null}
            </View>
            <Text style={{ fontSize: 15, flex: 1, color: colors.ink }}>{r.label}</Text>
          </Pressable>
        );
      })}
      {code ? <Field label={other ? p.noteLabel : p.noteOptionalLabel} value={note} onChangeText={setNote} maxLength={500} multiline autoFocus={other} /> : null}
      {hint ? <Text style={{ color: colors.muted }}>{hint}</Text> : null}
      {problem ?? p.error ? <Banner tone="danger" text={(problem ?? p.error)!} /> : null}
      <Button variant="danger" title={p.confirmLabel} onPress={confirm} loading={p.busy} />
      <Button variant="secondary" title={p.keepLabel} onPress={p.onKeep} disabled={p.busy} />
    </View>
  );
}
