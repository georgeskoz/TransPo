import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ReportProblem, Row, colors } from '@transpo/ui';
import { km, money, type DriverTripItem } from '@transpo/client';
import { useDriver } from './driver-context';

export const whenLabel = (iso: string, locale: 'fr' | 'en') =>
  new Date(iso).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** One past ride (Earnings and My rides): what it paid; tap for the details and "Report a problem". */
export function RideLine({ t }: { t: DriverTripItem }) {
  const { s, api, locale } = useDriver();
  const [open, setOpen] = useState(false);
  const r = s.rides;
  const taxi = t.service_type === 'taxi';
  const paid = t.card_cents + t.cash_cents;
  const cancelled = t.status === 'cancelled';
  const pay = t.payment_method === 'cash' ? r.paymentCash : t.payment_method === 'invoice' ? r.paymentInvoice : r.paymentCard;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: colors.line }}>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 }}>
        <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 2, backgroundColor: taxi ? colors.taxi : colors.parcel }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontWeight: '700' }}>{`${taxi ? s.taxi : s.parcel} · ${whenLabel(t.ended_at, locale)}`}</Text>
          {t.dropoff_address ? <Text style={{ color: colors.muted }} numberOfLines={1}>{t.dropoff_address}</Text> : null}
          <Text style={{ color: colors.muted }}>
            {cancelled ? s.tripCancelled : [t.distance_m > 0 ? km(t.distance_m, locale) : null, pay,
              t.tip_cents > 0 ? s.tipIncluded(money(t.tip_cents, locale)) : null].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <Text style={{ fontSize: 17, fontWeight: '800', color: cancelled && !paid ? colors.muted : colors.ink }}>{money(paid, locale)}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
      </Pressable>
      {open ? (
        <View style={{ gap: 6, paddingBottom: 12, paddingLeft: 14 }}>
          <Row label={s.status} value={cancelled ? (t.cancelled_by ? r.by[t.cancelled_by] : r.cancelled) : r.completed} />
          <Row label={r.customer} value={t.street_hail ? r.streetHail : t.rider_first_name || '—'} />
          <Row label={s.from} value={t.pickup_address ?? '—'} />
          <Row label={s.to} value={t.dropoff_address ?? '—'} />
          {t.fare_cents != null ? <Row label={r.fare} value={`${money(t.fare_cents, locale)} · ${pay}`} /> : null}
          <Row label={r.youGot} value={money(paid, locale)} strong />
          <Row label={r.rideNo} value={t.id.slice(0, 8).toUpperCase()} />
          <ReportProblem api={api} s={s} locale={locale} role="driver" tripId={t.id} report={t.report} />
        </View>
      ) : null}
    </View>
  );
}
