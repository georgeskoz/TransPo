/**
 * "Report a problem" on a ride, in both apps: a reason and a note, sent to staff only. Shows the state
 * of the last report (received, under review, resolved) once there is one.
 */
import { useState } from 'react';
import { Text, View } from 'react-native';
import { REPORT_CATEGORIES, errorText, type Locale, type ReportCategory, type Strings, type TransPoClient, type TripReportState } from '@transpo/client';
import { Banner, Button, CancelReasonPicker, colors } from './index';

export interface ReportProblemProps {
  api: TransPoClient;
  s: Strings;
  locale: Locale;
  /** Who is reporting. */
  role: 'rider' | 'driver';
  tripId: string;
  /** The person's latest report on this ride, from the ride history. */
  report?: TripReportState | null;
}

export function ReportProblem({ api, s, locale, role, tripId, report }: ReportProblemProps) {
  const r = s.report;
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<TripReportState | null>(report ?? null);
  const [justSent, setJustSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(category: ReportCategory, note?: string) {
    setBusy(true); setError(undefined);
    try {
      setMine(await api.reportTrip(tripId, category, note));
      setJustSent(true); setOpen(false);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  if (open) {
    return (
      <View style={{ gap: 8 }}>
        <Text style={{ color: colors.muted }}>{r.privacy}</Text>
        <CancelReasonPicker<ReportCategory>
          title={role === 'rider' ? r.titleDriver : r.titleRider}
          reasons={REPORT_CATEGORIES[role].map((code) => ({ code, label: r[code] }))}
          hint={(code) => (code === 'safety' ? r.emergency : undefined)}
          noteLabel={r.note} noteOptionalLabel={r.noteOptional} confirmLabel={r.send} keepLabel={r.cancel}
          pickReasonText={r.pick} noteNeededText={r.needNote}
          busy={busy} error={error} onConfirm={(c, note) => { void send(c, note); }} onKeep={() => { setOpen(false); setError(undefined); }}
        />
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      {justSent ? <Banner text={r.sent} /> : mine ? <Text style={{ color: colors.muted }}>{r.yours} · {r[mine.category]} · {r[mine.status]}</Text> : null}
      <Button variant="secondary" title={mine ? r.again : r.button} onPress={() => { setJustSent(false); setOpen(true); }} />
    </View>
  );
}
