import { useCallback, useState } from 'react';
import { ActivityIndicator, Image, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Banner, Button, Card, Field, Label, RatingBadge, RatingPrompt, ReportProblem, Row, Screen, colors } from '@transpo/ui';
import { errorText, km, money, type DriverTripDetail } from '@transpo/client';
import { SERVICE_CENTER, fitViewport, toScreen } from '@transpo/geo';
import { useDriver } from '@/src/driver-context';
import { useNightMap } from '@/src/device-settings';
import { FareBreakdown } from '@/src/earnings';
import { Segment } from '@/src/navigation';
import { whenLabel } from '@/src/ride-line';

/** One past ride: pay, customer, map, from/to with times, how the pay adds up, rate, dispute, report. */
export default function TripScreen() {
  const { s, api, locale } = useDriver();
  const x = s.trip, r = s.rides;
  const { id } = useLocalSearchParams<{ id: string }>();
  const [t, setT] = useState<DriverTripDetail>();
  const [error, setError] = useState<string>();
  useFocusEffect(useCallback(() => {
    api.payments.tripDetail(id).then((d) => { setT(d); setError(undefined); }).catch((e) => setError(errorText(e, locale)));
  }, [api, id, locale]));

  if (!t) return <Screen>{error ? <Banner tone="danger" text={error} /> : <ActivityIndicator />}</Screen>;
  const taxi = t.service_type === 'taxi', cancelled = t.status === 'cancelled', cash = t.payment_method === 'cash';
  // Older rides (and servers) don't know TransPo's part of the cash: then all of it shows as received.
  const share = !cash || (t.cash?.due_cents ?? 0) > 0;
  const pay = t.earnings.pending ? s.earn.pending : cash ? r.paymentCash : t.payment_method === 'invoice' ? r.paymentInvoice : r.paymentCard;
  const mins = (sec: number | null) => (sec == null ? undefined : x.mins(Math.max(1, Math.round(sec / 60))));
  const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale === 'fr' ? 'fr-CA' : 'en-CA', { hour: '2-digit', minute: '2-digit' }) : '');

  return (
    <Screen>
      <View style={{ alignItems: 'center', gap: 2, paddingVertical: 8 }}>
        <Text style={{ color: colors.muted }}>{whenLabel((t.times.completed_at ?? t.times.cancelled_at ?? t.times.requested_at)!, locale)}</Text>
        <Text style={{ fontSize: 48, fontWeight: '900', color: colors.ink, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit accessibilityRole="header">{money(t.earnings.total_cents, locale)}</Text>
        <Text style={{ color: colors.muted, fontWeight: '600' }}>{share ? x.yourEarnings : x.cashReceived} · {taxi ? s.taxi : s.parcel}</Text>
      </View>
      {cancelled ? <Banner tone="warn" text={t.cancelled_by ? r.by[t.cancelled_by] : r.cancelled} /> : null}

      {t.earnings.pending ? <Banner tone="warn" text={s.earn.pendingHint} /> : null}

      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.muted }}>{r.customer}</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{t.customer ? t.customer.name || '—' : r.streetHail}</Text>
          </View>
          {t.customer ? <RatingBadge label="" rating={t.customer.rating} s={s} locale={locale} /> : null}
        </View>
      </Card>

      <Card>
        <TripMap t={t} />
        <Label>{x.route}</Label>
        {t.times.accepted_at && !t.street_hail ? <Stop dot="hollow" title={x.accepted} time={clock(t.times.accepted_at)} line /> : null}
        <Stop dot="pickup" title={t.pickup.address ?? '—'} time={clock(t.times.started_at ?? t.times.arrived_at)} line
          sub={[t.times.started_at ? (taxi ? x.pickedUp : x.parcelPickedUp) : t.times.arrived_at ? x.arrived : null, t.street_hail ? null : mins(t.to_pickup_seconds)].filter(Boolean).join(' · ')} />
        {t.stops.map((p, i) => <Stop key={i} dot="hollow" title={p.address ?? '—'} sub={s.stopN(i + 1)} line />)}
        <Stop dot="dropoff" title={t.dropoff.address ?? '—'} time={clock(t.times.completed_at)}
          sub={cancelled ? undefined : [taxi ? x.droppedOff : x.delivered, mins(t.ride_seconds)].filter(Boolean).join(' · ')} />
        {cancelled ? null : <Row label={x.distance} value={km(t.distance_m, locale)} />}
        {t.estimate_cents != null && taxi && !cancelled ? <Row label={x.estimate} value={money(t.estimate_cents, locale)} /> : null}
        {t.fare_cents != null ? <Row label={x.final} value={`${money(t.fare_cents, locale)} · ${pay}`} /> : null}
        <Row label={r.rideNo} value={t.id.slice(0, 8).toUpperCase()} />
      </Card>

      {t.earnings.lines.length ? (
        <Card>
          <Label>{x.how}</Label>
          {share ? null : <Text style={{ color: colors.muted }}>{x.cashHow}</Text>}
          {t.earnings.lines.map((l) => <Row key={l.code} label={x.lines[l.code]} value={money(l.amount_cents, locale)} />)}
          {!share ? null : (
            <>
              <View style={{ height: 1, backgroundColor: colors.line }} />
              <Row strong label={x.yourEarnings} value={money(t.earnings.total_cents, locale)} />
            </>
          )}
          {cash && share && t.cash ? (
            <>
              <Row label={x.cashReceived} value={money(t.cash.collected_cents, locale)} />
              <Row label={x.cashDue} value={money(t.cash.due_cents, locale)} />
              <Text style={{ color: colors.muted }}>{x.cashDueHow}</Text>
            </>
          ) : null}
        </Card>
      ) : null}
      {t.fare_breakdown && t.fare_breakdown.customer_cents > 0 ? <FareBreakdown f={t.fare_breakdown} title={x.split} /> : null}

      {t.can_rate ? (
        <Card><RatingPrompt api={api} s={s} locale={locale} tripId={t.id} prompt={x.rate} commentLabel={s.rateRiderComment} /></Card>
      ) : t.my_stars ? <Card><Row label={x.youRated} value={'★'.repeat(t.my_stars)} /></Card> : null}

      <Card>
        {cancelled ? null : <Dispute tripId={t.id} onSent={(report) => setT({ ...t, report })} />}
        <ReportProblem key={t.report?.created_at ?? 'none'} api={api} s={s} locale={locale} role="driver" tripId={t.id} report={t.report} />
      </Card>
    </Screen>
  );
}

/** Dispute the price: a "fare" report to staff, with what should be corrected. */
function Dispute({ tripId, onSent }: { tripId: string; onSent: (r: NonNullable<DriverTripDetail['report']>) => void }) {
  const { s, api, locale } = useDriver();
  const x = s.trip;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  async function send() {
    setBusy(true); setError(undefined);
    try { onSent(await api.reportTrip(tripId, 'fare', note.trim())); setSent(true); setOpen(false); setNote(''); }
    catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }
  if (!open) {
    return (
      <View style={{ gap: 8 }}>
        {sent ? <Banner text={s.report.sent} /> : null}
        <Button variant="secondary" title={x.dispute} onPress={() => { setSent(false); setOpen(true); }} />
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Label>{x.dispute}</Label>
      <Text style={{ color: colors.muted }}>{x.disputeHint}</Text>
      <Field label={x.disputeNote} value={note} onChangeText={setNote} multiline maxLength={1000} />
      {error ? <Banner tone="danger" text={error} /> : null}
      <Button title={x.disputeSend} onPress={() => { void send(); }} loading={busy} disabled={!note.trim()} />
      <Button variant="secondary" title={s.report.cancel} onPress={() => { setOpen(false); setError(undefined); }} />
    </View>
  );
}

/** One line of the route, joined to the next. */
function Stop({ dot, title, sub, time, line }: { dot: 'hollow' | 'pickup' | 'dropoff'; title: string; sub?: string; time?: string; line?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <View style={{ width: 16, alignItems: 'center' }}>
        <View style={{ marginTop: 3, width: 14, height: 14, borderRadius: dot === 'dropoff' ? 3 : 7, borderWidth: 3, borderColor: dot === 'hollow' ? '#93A5CF' : dot === 'pickup' ? colors.brand : colors.ink, backgroundColor: '#fff' }} />
        {line ? <View style={{ flex: 1, width: 3, backgroundColor: '#93A5CF', marginVertical: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: line ? 14 : 4 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{title}</Text>
        {sub ? <Text style={{ color: colors.muted }}>{sub}</Text> : null}
      </View>
      {time ? <Text style={{ color: colors.ink, fontVariant: ['tabular-nums'] }}>{time}</Text> : null}
    </View>
  );
}

const MAP_H = 200;
/** The way driven, on the map (pickup and drop-off only once the GPS trail is erased). */
function TripMap({ t }: { t: DriverTripDetail }) {
  const { geo } = useDriver();
  const night = useNightMap();
  const [w, setW] = useState(0);
  const pts = [t.pickup, ...(t.path.length > 1 ? t.path : t.stops), t.dropoff];
  const fit = w > 0 ? fitViewport(pts, w, MAP_H, SERVICE_CENTER, 28, 16) : undefined;
  const v = fit ? { center: fit.center, zoom: fit.zoom, width: w, height: MAP_H } : undefined;
  const url = v ? geo.mapImageUrl({ ...v, night }) : undefined;
  const path = v && t.path.length > 1 ? t.path.map((p) => toScreen(v, p)) : [];
  const pin = (p: { lat: number; lng: number }, square: boolean) => {
    if (!v) return null;
    const q = toScreen(v, p);
    return <View style={{ position: 'absolute', left: q.x - 9, top: q.y - 9, width: 18, height: 18, borderRadius: square ? 4 : 9, backgroundColor: square ? colors.ink : colors.brand, borderWidth: 3, borderColor: '#fff' }} />;
  };
  return (
    <View onLayout={(e) => setW(Math.min(1280, Math.round(e.nativeEvent.layout.width)))} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ height: MAP_H, borderRadius: 12, overflow: 'hidden', backgroundColor: night ? '#1F2937' : '#E8EEF3', marginBottom: 6 }}>
      {url ? <Image source={{ uri: url }} style={{ position: 'absolute', width: w, height: MAP_H }} resizeMode="cover" /> : null}
      {path.slice(1).map((b, i) => <Segment key={i} a={path[i]!} b={b} color={night ? '#60A5FA' : colors.brand} width={5} />)}
      {pin(t.pickup, false)}
      {pin(t.dropoff, true)}
      {geo.attribution ? <Text style={{ position: 'absolute', right: 6, bottom: 3, fontSize: 10, color: colors.muted }}>{geo.attribution}</Text> : null}
    </View>
  );
}
