import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Banner, Button, Card, Label, ReportProblem, Row, colors } from '@transpo/ui';
import { driverNumber, errorText, isActive, money, type RiderTripItem } from '@transpo/client';
import { useApp } from './app-context';
import { RatePrompt } from './rate';
import { TripReceipt } from './receipt';

const PAGE = 20;

/** The rider's past rides and deliveries: driver, car, fare; tap for the receipt, the rating (14 days) and "Report a problem". */
export function RideHistory({ hide }: { hide: string[] }) {
  const { s, api, locale, live, dismissed } = useApp();
  const [trips, setTrips] = useState<RiderTripItem[]>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current; // only the last request counts
    api.myTrips({ limit: PAGE })
      .then((r) => { if (n === asked.current) { setTrips(r.trips); setMore(r.trips.length >= PAGE); setError(undefined); } })
      .catch((e) => { if (n === asked.current) setError(errorText(e, locale)); });
  }, [api, locale]);
  // Read again when the tab shows, and while it stays open: when a ride ends or its card is closed (it
  // moves from the card to this list), and when the app comes back to the front.
  const ended = Object.values(live).filter((t) => !isActive(t)).map((t) => `${t.id}:${t.status}`).sort().join();
  const closed = dismissed.join();
  useFocusEffect(useCallback(() => { load(); }, [load, ended, closed])); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') load(); });
    return () => sub.remove();
  }, [load]);

  async function loadMore() {
    const last = trips?.[trips.length - 1];
    if (!trips || !last) return;
    setBusy(true);
    const n = asked.current;
    try {
      const r = await api.myTrips({ limit: PAGE, before: last.ended_at });
      if (n !== asked.current) return; // the list was read again meanwhile
      setTrips([...trips, ...r.trips.filter((x) => !trips.some((y) => y.id === x.id))]);
      setMore(r.trips.length >= PAGE);
    } catch (e) { setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  const shown = trips?.filter((t) => !hide.includes(t.id));
  return (
    <>
      <Label>{s.rides.title}</Label>
      {error ? <Banner tone="danger" text={error} /> : null}
      {shown && !shown.length ? <Text style={{ color: colors.muted }}>{s.rides.none}</Text> : null}
      {shown?.map((t) => <Ride key={t.id} t={t} />)}
      {more ? <Button variant="secondary" title={s.loadMore} onPress={() => { void loadMore(); }} loading={busy} /> : null}
    </>
  );
}

function Ride({ t }: { t: RiderTripItem }) {
  const { s, api, locale } = useApp();
  const [open, setOpen] = useState(false);
  const r = s.rides;
  const taxi = t.service_type === 'taxi';
  const car = t.driver?.vehicle;
  const when = new Date(t.ended_at).toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const status = t.status === 'cancelled' && t.cancelled_by ? r.by[t.cancelled_by] : r[t.status];
  return (
    <Card>
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ gap: 2 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ fontSize: 16, fontWeight: '700', flex: 1 }}>{`${taxi ? s.taxi : s.parcel} · ${when}`}</Text>
          <Text style={{ fontSize: 16, fontWeight: '800' }}>{t.fare_cents != null ? money(t.fare_cents, locale) : ''}</Text>
        </View>
        {t.dropoff_address ? <Text style={{ color: colors.muted }} numberOfLines={1}>{t.dropoff_address}</Text> : null}
        <Text style={{ color: colors.muted }}>{[status, t.driver?.name, t.my_stars ? `★ ${t.my_stars}` : t.can_rate ? `☆ ${s.rateRide}` : null].filter(Boolean).join(' · ')} {open ? '▴' : '▾'}</Text>
      </Pressable>
      {open ? (
        <View style={{ gap: 6 }}>
          <Row label={s.from} value={t.pickup_address ?? '—'} />
          <Row label={s.to} value={t.dropoff_address ?? '—'} />
          {t.driver ? <Row label={r.driver} value={[t.driver.name, t.driver.number != null ? `#${driverNumber(t.driver.number)}` : null].filter(Boolean).join(' · ') || '—'} /> : null}
          {car ? <Row label={s.insp.vehicle} value={[car.colour, car.make, car.model, car.plate].filter(Boolean).join(' ')} /> : null}
          {t.payment_method && t.status === 'completed' ? <Row label={s.payment} value={t.payment_method === 'cash' ? r.paymentCash : t.payment_method === 'invoice' ? r.paymentInvoice : r.paymentCard} /> : null}
          <Row label={r.rideNo} value={t.id.slice(0, 8).toUpperCase()} />
          {t.status === 'completed' ? <TripReceipt tripId={t.id} /> : null}
          {t.can_rate ? <RatePrompt tripId={t.id} /> : t.my_stars ? <Row label={s.trip.youRated} value={'★'.repeat(t.my_stars)} /> : null}
          {t.driver ? <ReportProblem api={api} s={s} locale={locale} role="rider" tripId={t.id} report={t.report} /> : null}
        </View>
      ) : null}
    </Card>
  );
}
