import { useState } from 'react';
import { Image, Linking, Text, View } from 'react-native';
import { Banner, Button, Divider, Row, colors } from '@transpo/ui';
import { errorText, km, money, type Receipt } from '@transpo/client';
import { useApp } from './app-context';
import { BrandLogo } from './brand';

const TIPS = [200, 500, 1000];

/** Receipt for a completed trip, with refunds and an optional tip after the ride. */
export function TripReceipt({ tripId }: { tripId: string }) {
  const { s, api, locale } = useApp();
  const [r, setR] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: 'info' | 'danger' }>();

  async function load() {
    setBusy(true);
    try { setR(await api.payments.receipt(tripId)); } catch (e) { setNote({ text: errorText(e, locale), tone: 'danger' }); } finally { setBusy(false); }
  }
  async function tip(cents: number) {
    setBusy(true);
    try {
      await api.payments.tip(tripId, cents);
      setNote({ text: s.tipSent, tone: 'info' });
      setR(await api.payments.receipt(tripId));
    } catch (e) { setNote({ text: errorText(e, locale), tone: 'danger' }); } finally { setBusy(false); }
  }

  if (!r) return <>{note ? <Banner text={note.text} tone={note.tone} /> : null}<Button title={s.viewReceipt} variant="secondary" onPress={load} loading={busy} /></>;
  // Quebec receipts are French first, with the English name after it.
  const fr = r.primary_language === 'fr';
  const label = (l: Receipt['lines'][number]) => {
    if (fr && l.label_fr) return locale === 'en' && l.label_en && l.label_en !== l.label_fr ? `${l.label_fr} / ${l.label_en}` : l.label_fr;
    const own = locale === 'en' ? l.label_en : l.label_fr;
    return own ?? (l.code === 'FARE' ? s.fare : l.code === 'TIP' ? s.tip : l.label);
  };
  const qi = r.qc_invoice;
  const qt = r.qc_transaction;
  return (
    <>
      <Divider />
      {r.brand ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <BrandLogo brand={r.brand} size={28} />
          <View>
            <Text style={{ fontWeight: '800', fontSize: 16 }}>{r.brand.name}</Text>
            {(fr || locale !== 'en' ? r.brand.powered_by_fr : r.brand.powered_by_en) ? (
              <Text style={{ color: colors.muted, fontSize: 12 }}>{fr || locale !== 'en' ? r.brand.powered_by_fr : r.brand.powered_by_en}</Text>
            ) : null}
          </View>
        </View>
      ) : null}
      <Text style={{ fontWeight: '700' }}>{s.receiptNumber} {r.receipt_number}</Text>
      {qi ? <Text style={{ color: colors.muted, fontSize: 13 }}>{qi.pricing_type_label} · {qi.tax_mention}</Text> : null}
      {r.lines.map((l) => <Row key={l.code} label={label(l)} value={money(l.amount_cents, locale)} />)}
      <Row label={s.paid} value={money(r.total_cents, locale)} strong />
      {r.fare_basis === 'meter' && r.meter ? (
        <Text style={{ color: colors.muted }}>{s.metered}: {km(r.meter.distance_m, locale)} · {s.waitingTime} {Math.round(r.meter.wait_seconds / 60)} min · {s.estimateWas} {money(r.estimate_total_cents, locale)}</Text>
      ) : null}
      {r.fare_basis === 'estimate' ? <Text style={{ color: colors.muted }}>{s.noMeterReading}</Text> : null}
      {r.tip_after_trip_cents ? <Row label={s.tip} value={money(r.tip_after_trip_cents, locale)} /> : null}
      {r.refunds.map((x, i) => <Row key={i} label={`${s.refunded} · ${x.reason}`} value={`−${money(x.amount_cents, locale)}`} />)}
      {r.refunds.length || r.tip_after_trip_cents ? <Row label={s.netPaid} value={money(r.net_paid_cents, locale)} strong /> : null}
      {r.supplier.gst_hst_number ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.supplier}: {r.supplier.name ?? '—'} · {s.taxNumbers} {r.supplier.gst_hst_number}{r.supplier.qst_number ? ` · TVQ/QST ${r.supplier.qst_number}` : ''}</Text> : null}
      {r.operator ? <Text style={{ color: colors.muted, fontSize: 13 }}>{s.operator}: {r.operator.name}{r.operator.ctq_number ? ` · ${s.ctqNumber} ${r.operator.ctq_number}` : ''}</Text> : null}
      <Text style={{ color: colors.muted, fontSize: 13 }}>{s.paymentCollectedBy}: {r.platform.name}</Text>
      {qi && qt ? (
        <>
          <Text style={{ color: colors.muted, fontSize: 13 }}>{qi.payment_mention} · {qi.document_label}</Text>
          <Text style={{ color: colors.muted, fontSize: 13 }}>No transaction SEV {qt.sev_number} · {qt.device_id}</Text>
          {qt.notice ? <Text style={{ fontWeight: '700' }}>{qt.notice}</Text> : (
            <>
              {qt.qr_png ? <Image source={{ uri: qt.qr_png }} style={{ width: 120, height: 120 }} accessibilityLabel={s.rqQrCode} /> : null}
              {qt.qr_url ? <Text style={{ color: colors.brand }} onPress={() => Linking.openURL(qt.qr_url!)}>{qt.online_link_label}</Text> : null}
              <Text style={{ color: colors.muted, fontSize: 13 }}>MEV-WEB {qt.rq_transaction_id} · {qt.rq_processed_at ? new Date(qt.rq_processed_at).toLocaleString(locale === 'en' ? 'en-CA' : 'fr-CA') : ''}</Text>
            </>
          )}
        </>
      ) : null}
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
