import { useState } from 'react';
import { Text } from 'react-native';
import { Banner, Button, Divider, Row, colors } from '@transpo/ui';
import { km, money, type Receipt } from '@transpo/client';
import { useApp } from './app-context';

const TIPS = [200, 500, 1000];

/** Receipt for a completed trip, with refunds and an optional tip after the ride. */
export function TripReceipt({ tripId }: { tripId: string }) {
  const { s, api, locale } = useApp();
  const [r, setR] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: 'info' | 'danger' }>();

  async function load() {
    setBusy(true);
    try { setR(await api.payments.receipt(tripId)); } catch (e) { setNote({ text: (e as Error).message, tone: 'danger' }); } finally { setBusy(false); }
  }
  async function tip(cents: number) {
    setBusy(true);
    try {
      await api.payments.tip(tripId, cents);
      setNote({ text: s.tipSent, tone: 'info' });
      setR(await api.payments.receipt(tripId));
    } catch (e) { setNote({ text: (e as Error).message, tone: 'danger' }); } finally { setBusy(false); }
  }

  if (!r) return <>{note ? <Banner text={note.text} tone={note.tone} /> : null}<Button title={s.viewReceipt} variant="secondary" onPress={load} loading={busy} /></>;
  const label = (code: string, fallback: string) => (code === 'FARE' ? s.fare : code === 'TIP' ? s.tip : fallback);
  return (
    <>
      <Divider />
      <Text style={{ fontWeight: '700' }}>{s.receiptNumber} {r.receipt_number}</Text>
      {r.lines.map((l) => <Row key={l.code} label={label(l.code, l.label)} value={money(l.amount_cents, locale)} />)}
      <Row label={s.paid} value={money(r.total_cents, locale)} strong />
      {r.fare_basis === 'meter' && r.meter ? (
        <Text style={{ color: colors.muted }}>{s.metered}: {km(r.meter.distance_m, locale)} · {s.waitingTime} {Math.round(r.meter.wait_seconds / 60)} min · {s.estimateWas} {money(r.estimate_total_cents, locale)}</Text>
      ) : null}
      {r.fare_basis === 'estimate' ? <Text style={{ color: colors.muted }}>{s.noMeterReading}</Text> : null}
      {r.tip_after_trip_cents ? <Row label={s.tip} value={money(r.tip_after_trip_cents, locale)} /> : null}
      {r.refunds.map((x, i) => <Row key={i} label={`${s.refunded} · ${x.reason}`} value={`−${money(x.amount_cents, locale)}`} />)}
      {r.refunds.length || r.tip_after_trip_cents ? <Row label={s.netPaid} value={money(r.net_paid_cents, locale)} strong /> : null}
      {r.supplier.gst_hst_number ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.supplier}: {r.supplier.name ?? '—'} · {s.taxNumbers} {r.supplier.gst_hst_number}{r.supplier.qst_number ? ` · TVQ/QST ${r.supplier.qst_number}` : ''}</Text> : null}
      {!r.tip_after_trip_cents ? (
        <>
          <Text style={{ fontWeight: '600' }}>{s.addTip}</Text>
          {TIPS.map((c) => <Button key={c} title={money(c, locale)} variant="secondary" onPress={() => tip(c)} disabled={busy} />)}
        </>
      ) : null}
      {note ? <Banner text={note.text} tone={note.tone} /> : null}
    </>
  );
}
