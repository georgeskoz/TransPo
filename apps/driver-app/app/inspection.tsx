import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner, Button, Card, Field, Label, Row, Screen, Title, colors } from '@transpo/ui';
import { Checkbox, TextLink } from '@transpo/ui/src/auth-parts';
import { errorText, type InspectionForm, type InspectionItemCode } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { inspectionStatusText } from '@/src/inspection-status';

type Answer = 'ok' | 'defect';

/**
 * Pro Taxi daily vehicle inspection: the driver checks each item on the car on file, marks it OK or
 * defect, reads the statement (their name, today's date, the plate) and certifies. A certification opens
 * taxi mode for 24 hours from signing; a defect report keeps the driver out of taxi until a new clean certification.
 * Opened by "GO" (?go=taxi|both) when it is due: once certified, Home goes online by itself.
 */
export default function InspectionScreen() {
  const { api, s, locale, setGoOnlineAs } = useDriver();
  const params = useLocalSearchParams<{ go?: string }>();
  const go = params.go === 'taxi' || params.go === 'both' ? params.go : undefined;
  // Still valid: the checklist stays folded unless the driver wants to renew early.
  const [again, setAgain] = useState(false);
  const x = s.insp;
  const insets = useSafeAreaInsets();
  const [form, setForm] = useState<InspectionForm | null>();
  const [answers, setAnswers] = useState<Partial<Record<InspectionItemCode, Answer>>>({});
  const [note, setNote] = useState('');
  const [certified, setCertified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<'signed' | 'reported'>();

  const load = useCallback(() => {
    api.inspection().then(setForm).catch((e) => { setForm(null); setError(errorText(e, locale)); });
  }, [api, locale]);
  useFocusEffect(load);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const header = (
    <View style={{ paddingTop: insets.top }}>
      <TextLink title={`‹ ${x.back}`} onPress={goBack} align="left" />
      <Title sub={form ? `${form.operator_name} · ${form.date[locale]}` : undefined}>{x.title}</Title>
    </View>
  );
  if (form === undefined) return <Screen>{header}<Text style={{ color: colors.muted }}>…</Text></Screen>;
  if (form === null) return <Screen>{header}{error ? <Banner tone="danger" text={error} /> : null}</Screen>;

  const items = form.items.filter((i) => i.applies);
  const skipped = form.items.filter((i) => !i.applies);
  const complete = items.every((i) => answers[i.code]);
  const defects = items.some((i) => answers[i.code] === 'defect');

  async function sign() {
    if (!form) return;
    setBusy(true); setError(undefined);
    try {
      const r = await api.signInspection({
        items: answers, defect_note: defects && note.trim() ? note.trim() : undefined, locale, text_version: form.text_version, certify: true,
      });
      if (r.result === 'passed' && go) { setGoOnlineAs(go); goBack(); return; }
      setAgain(false);
      setDone(r.result === 'passed' ? 'signed' : 'reported');
      setAnswers({}); setNote(''); setCertified(false);
      load();
    } catch (e) {
      setError(errorText(e, locale));
      if ((e as { code?: string }).code === 'inspection_text_changed') load();
    } finally { setBusy(false); }
  }

  const status = inspectionStatusText(form, s, locale);
  return (
    <Screen>
      {header}
      {done ? <Banner tone={done === 'signed' ? 'info' : 'warn'} text={x[done]} /> : null}
      {status ? <Banner tone={status.tone} text={status.text} /> : null}
      {go && form.status !== 'valid' ? <Banner text={x.thenOnline} /> : null}
      {form.status === 'valid' && !again ? (
        <Button variant="secondary" title={x.again} onPress={() => { setDone(undefined); setAgain(true); }} />
      ) : !form.vehicle ? null : (
        <>
          <Card>
            <Row label={x.driver} value={form.driver_name ?? '—'} />
            <Row label={x.date} value={form.date[locale]} />
            <Row label={x.plate} value={form.vehicle.plate} strong />
            <Row label={x.vehicle} value={[form.vehicle.make, form.vehicle.model, form.vehicle.model_year].filter(Boolean).join(' ')} />
          </Card>

          <Label>{x.checklist}</Label>
          <Card>
            <Text style={{ color: colors.muted, marginBottom: 4 }}>{x.checklistHint}</Text>
            {items.map((i) => (
              <View key={i.code} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line, gap: 8 }}>
                <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{i.label[locale]}</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Choice label={x.ok} selected={answers[i.code] === 'ok'} tone={colors.parcel} onPress={() => setAnswers({ ...answers, [i.code]: 'ok' })} />
                  <Choice label={x.defectChoice} selected={answers[i.code] === 'defect'} tone={colors.danger} onPress={() => setAnswers({ ...answers, [i.code]: 'defect' })} />
                </View>
              </View>
            ))}
            {skipped.map((i) => (
              <View key={i.code} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line }}>
                <Text style={{ color: colors.muted }}>{i.label[locale]} · {x.notApplicable}</Text>
              </View>
            ))}
          </Card>

          {defects ? (
            <>
              <Banner tone="warn" text={x.defectWarning} />
              <Field label={x.defectNote} placeholder={x.defectNoteHint} value={note} onChangeText={setNote} multiline maxLength={1000} />
            </>
          ) : null}

          <Label>{x.certificate}</Label>
          <Card>
            <Text style={{ fontSize: 15, lineHeight: 22, color: colors.ink }}>{form.certificate?.[locale]}</Text>
          </Card>
          <Checkbox checked={certified} onChange={setCertified} label={x.certify} />
          {error ? <Banner tone="danger" text={error} /> : null}
          <Button
            title={defects ? x.signDefect : x.sign}
            variant={defects ? 'danger' : 'primary'}
            disabled={!complete || !certified}
            loading={busy}
            onPress={sign}
          />
        </>
      )}
    </Screen>
  );
}

function Choice({ label, selected, tone, onPress }: { label: string; selected: boolean; tone: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={label} onPress={onPress}
      style={{ flex: 1, minHeight: 44, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center',
        borderColor: selected ? tone : colors.line, backgroundColor: selected ? tone : colors.card }}
    >
      <Text style={{ fontWeight: '700', color: selected ? '#fff' : colors.ink }}>{label}</Text>
    </Pressable>
  );
}
