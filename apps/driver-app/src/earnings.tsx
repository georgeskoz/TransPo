import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Banner, Button, Card, Label, Row, Segmented, colors } from '@transpo/ui';
import { errorText, km, money, type EarningsPeriodName, type EarningsReport, type EarningsTotals } from '@transpo/client';
import { useDriver } from './driver-context';
import { RideLine } from './ride-line';

const SHORT_LIST = 4;
const tag = (locale: 'fr' | 'en') => (locale === 'fr' ? 'fr-CA' : 'en-CA');
/** Calendar days as text (YYYY-MM-DD), so the phone's time zone never moves them. */
const day = (d: string) => new Date(`${d}T12:00:00`);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayBefore = (d: string) => { const x = day(d); x.setDate(x.getDate() - 1); return ymd(x); };

function periodTitle(r: Pick<EarningsReport, 'period' | 'from' | 'to'>, locale: 'fr' | 'en') {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => day(d).toLocaleDateString(tag(locale), o);
  if (r.period === 'day') return f(r.from, { weekday: 'long', day: 'numeric', month: 'long' });
  if (r.period === 'week') return `${f(r.from, { day: 'numeric', month: 'short' })} – ${f(dayBefore(r.to), { day: 'numeric', month: 'short' })}`;
  return r.period === 'month' ? f(r.from, { month: 'long', year: 'numeric' }) : r.from.slice(0, 4);
}

/**
 * Earnings: one day, week, month or year at a time, with arrows to go back. The total, bars, the rides,
 * stats (per hour online, rides, time online), card / cash / company money, and where customers' payments went.
 */
export function EarningsTab() {
  const { s, api, locale } = useDriver();
  const e = s.earn;
  const [period, setPeriod] = useState<EarningsPeriodName>('day');
  /** Any day of the period shown; undefined = the current one. */
  const [date, setDate] = useState<string>();
  const [data, setData] = useState<EarningsReport>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const asked = useRef(0);

  // Fresh numbers each time the tab comes back into view (after a ride). Only the last request asked for counts.
  useFocusEffect(useCallback(() => {
    const n = ++asked.current;
    setBusy(true);
    api.payments.earningsReport(period, date)
      .then((d) => { if (n === asked.current) { setData(d); setError(undefined); } })
      .catch((x) => { if (n === asked.current) { setData(undefined); setError(errorText(x, locale)); } })
      .finally(() => { if (n === asked.current) setBusy(false); });
  }, [api, locale, period, date]));


  const r = data?.period === period ? data : undefined;
  const move = (d: string | undefined) => { setAll(false); setDate(d); };
  const st = r?.stats;
  const shown = r ? (all ? r.trips : r.trips.slice(0, SHORT_LIST)) : [];

  return (
    <>
      <Segmented<EarningsPeriodName> value={period} onChange={(p) => { setPeriod(p); move(undefined); }}
        options={[{ value: 'day', label: e.day }, { value: 'week', label: e.week }, { value: 'month', label: e.month }, { value: 'year', label: e.year }]} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Arrow icon="chevron-back" label={e.previous} disabled={!r || busy} onPress={() => { if (r) move(dayBefore(r.from)); }} />
        <Pressable style={{ flex: 1 }} disabled={!r || r.current} onPress={() => move(undefined)} accessibilityRole="button" accessibilityHint={r && !r.current ? e.back : undefined}>
          <Text style={{ textAlign: 'center', fontSize: 16, fontWeight: '700', color: colors.ink }}>{r ? periodTitle(r, locale) : ' '}</Text>
        </Pressable>
        <Arrow icon="chevron-forward" label={e.next} disabled={!r || busy || r.current} onPress={() => { if (r) move(r.to); }} />
      </View>
      {error ? <Banner text={error} tone="danger" /> : null}
      {!r && !error ? <ActivityIndicator /> : null}

      {r && st ? (
        <View style={{ gap: 12, opacity: busy ? 0.5 : 1 }}>
          <View style={{ alignItems: 'center', gap: 2, paddingVertical: 8 }}>
            <Text style={{ fontSize: 54, fontWeight: '900', color: colors.ink, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit accessibilityRole="header">{money(r.total_cents, locale)}</Text>
            {r.tips_cents > 0 ? <Text style={{ color: colors.muted }}>{e.inclTips(money(r.tips_cents, locale))}</Text> : null}
          </View>

          {r.bars.length ? <Bars key={`${r.period}${r.from}`} r={r} /> : null}

          <Card>
            <Label>{e.activity}</Label>
            {r.trips.length ? null : <Text style={{ color: colors.muted }}>{e.none}</Text>}
            {shown.map((t) => <RideLine key={t.id} t={t} />)}
            {!all && r.trips.length > SHORT_LIST ? <Button variant="secondary" title={e.seeAll} onPress={() => setAll(true)} /> : null}
            {all && r.trips_cut ? <Button variant="secondary" title={e.older} onPress={() => router.push('/rides')} /> : null}
          </Card>

          <Card>
            <Label>{e.stats}</Label>
            {st.per_hour_cents != null ? (
              <View style={{ marginBottom: 4 }}>
                <Text style={{ fontSize: 28, fontWeight: '900', color: colors.ink }}>{money(st.per_hour_cents, locale)} <Text style={{ fontSize: 16, fontWeight: '600' }}>{e.perHour}</Text></Text>
                <Text style={{ color: colors.muted }}>{e.noTips}</Text>
              </View>
            ) : null}
            <Row label={e.completed} value={String(st.completed)} />
            <Row label={e.notTaken} value={String(st.not_taken)} />
            {st.cancelled ? <Row label={e.cancelled} value={String(st.cancelled)} /> : null}
            <Row label={e.online} value={e.hm(Math.floor(st.online_seconds / 3600), Math.floor((st.online_seconds % 3600) / 60))} />
            <Row label={e.distance} value={km(st.distance_m, locale)} />
          </Card>

          {r.total_cents > 0 || (r.cash?.collected_cents ?? 0) > 0 ? (
            <Card>
              <Label>{s.earningsByService}</Label>
              {r.services.map((x) => (
                <Row key={x.service} label={`${x.service === 'taxi' ? s.earningsTaxi : s.earningsParcel} · ${x.trips}`} value={money(x.card_cents + x.cash_cents + x.invoice_cents + (x.pending_cents ?? 0), locale)} />
              ))}
              <View style={{ height: 1, backgroundColor: colors.line }} />
              <Row label={e.card} value={money(r.card_cents, locale)} />
              {r.cash_cents > 0 ? <Row label={e.cash} value={money(r.cash_cents, locale)} /> : null}
              {r.invoice_cents > 0 ? <Row label={e.invoice} value={money(r.invoice_cents, locale)} /> : null}
              {r.invoice_cents > 0 ? <Text style={{ color: colors.muted }}>{e.invoiceHint}</Text> : null}
              {r.pending_cents ? <Row label={e.pending} value={money(r.pending_cents, locale)} /> : null}
              {r.pending_cents ? <Text style={{ color: colors.muted }}>{e.pendingHint}</Text> : null}
              {r.cash && r.cash.collected_cents > 0 ? (
                <>
                  <View style={{ height: 1, backgroundColor: colors.line }} />
                  <Row strong label={e.total} value={money(r.total_cents, locale)} />
                  <Row label={e.collected} value={money(-r.cash.collected_cents, locale)} />
                  <Row strong label={r.cash.to_pay_cents < 0 ? e.youOwe : e.toPay} value={money(Math.abs(r.cash.to_pay_cents), locale)} />
                  <Text style={{ color: colors.muted }}>{r.cash.to_pay_cents < 0 ? e.oweNote : e.cashNote}</Text>
                </>
              ) : null}
            </Card>
          ) : null}

          {r.fare_breakdown.customer_cents > 0 ? <FareBreakdown f={r.fare_breakdown} title={s.fareBreakdown} hint={s.fareBreakdownHint} /> : null}
        </View>
      ) : null}
    </>
  );
}

function Arrow({ icon, label, onPress, disabled }: { icon: 'chevron-back' | 'chevron-forward'; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: colors.line, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.35 : 1 }}>
      <Ionicons name={icon} size={22} color={colors.ink} />
    </Pressable>
  );
}

/** Bars of the period: days of a week or month, months of a year. Tap one to read its amount. */
function Bars({ r }: { r: EarningsReport }) {
  const { s, locale } = useDriver();
  const today = ymd(new Date());
  const last = Math.max(0, r.bars.findLastIndex((b) => b.from <= today));
  const [picked, setPicked] = useState(r.current ? last : r.bars.length - 1);
  useEffect(() => { if (picked >= r.bars.length) setPicked(r.bars.length - 1); }, [picked, r.bars.length]);
  const max = Math.max(1, ...r.bars.map((b) => b.total_cents));
  const sel = r.bars[picked] ?? r.bars[r.bars.length - 1]!;
  const long = (d: string) => day(d).toLocaleDateString(tag(locale), r.period === 'year' ? { month: 'long' } : { weekday: 'long', day: 'numeric', month: 'long' });
  // 31 bars: only every fifth day is named.
  const short = (d: string, i: number) => (r.period === 'month' ? (i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : '') : day(d).toLocaleDateString(tag(locale), r.period === 'year' ? { month: 'narrow' } : { weekday: 'narrow' }));
  return (
    <Card>
      <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{`${long(sel.from)} · ${money(sel.total_cents, locale)} · ${s.tripsCount(sel.trips)}`}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: r.period === 'month' ? 2 : 8, height: 130 }}>
        {r.bars.map((b, i) => (
          <Pressable key={b.from} onPress={() => setPicked(i)} style={{ flex: 1, alignItems: 'center', gap: 4, height: '100%', justifyContent: 'flex-end' }}
            accessibilityRole="button" accessibilityLabel={`${long(b.from)}: ${money(b.total_cents, locale)}`}>
            <View style={{ width: '100%', borderRadius: r.period === 'month' ? 3 : 6, minHeight: 3, height: `${Math.round((b.total_cents / max) * 80)}%`, backgroundColor: i === picked ? colors.brand : '#93A5CF' }} />
            <View style={{ height: 18, width: 24, alignItems: 'center' }}>
              <Text style={{ fontSize: 12, color: i === picked ? colors.ink : colors.muted, fontWeight: i === picked ? '800' : '500' }} numberOfLines={1}>{short(b.from, i)}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

/** What customers paid, split: the driver, TransPo's fee, GST/QST, other fees (one stacked bar). */
export function FareBreakdown({ f, title, hint }: { f: EarningsTotals['fare_breakdown']; title: string; hint?: string }) {
  const { s, locale } = useDriver();
  const parts = [
    { label: s.fareYou, cents: f.driver_cents, color: colors.brand },
    { label: s.fareFee, cents: f.fee_cents, color: '#93A5CF' },
    { label: s.fareTax, cents: f.tax_cents, color: colors.parcel },
    { label: s.fareOther, cents: f.other_cents, color: colors.taxi },
  ].filter((p) => p.cents > 0);
  const whole = Math.max(1, parts.reduce((a, p) => a + p.cents, 0));
  const pct = (c: number) => Math.round((c / whole) * 100);
  return (
    <Card>
      <Label>{title}</Label>
      <Row label={s.farePaid} value={money(f.customer_cents, locale)} strong />
      <View style={{ flexDirection: 'row', height: 18, borderRadius: 9, overflow: 'hidden' }} accessibilityElementsHidden>
        {parts.map((p) => <View key={p.label} style={{ flex: p.cents, backgroundColor: p.color }} />)}
      </View>
      {parts.map((p) => (
        <View key={p.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: p.color }} />
          <Text style={{ flex: 1, color: colors.ink }}>{`${pct(p.cents)}${locale === 'fr' ? ' %' : '%'} ${p.label}`}</Text>
          <Text style={{ fontWeight: '700', color: colors.ink }}>{money(p.cents, locale)}</Text>
        </View>
      ))}
      {hint ? <Text style={{ color: colors.muted }}>{hint}</Text> : null}
    </Card>
  );
}
