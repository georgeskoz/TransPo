import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner, Card, Row, Screen, Segmented, Title, TopBar, colors } from '@transpo/ui';
import { ApiError, type TrackingView } from '@transpo/client';
import { useApp } from '@/src/app-context';
import { MapPreview } from '@/src/map';

const POLL_MS = 10_000;
const ENDED = ['delivered', 'cancelled', 'not_delivered'];

/**
 * Public parcel tracking page (the link the sender shares). Works signed out, on the web build
 * and as a deep link into the app. Shows status, the courier once the parcel is on its way, and
 * how it was delivered. The sender's address is never shown here.
 */
export default function TrackScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { s, api, locale, setLocale } = useApp();
  const [view, setView] = useState<TrackingView>();
  const [error, setError] = useState<'trackNotFound' | 'trackExpired' | 'searchFailed'>();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!token) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const v = await api.track(String(token));
        if (stop) return;
        setView(v); setError(undefined);
        if (!ENDED.includes(v.status)) timer = setTimeout(load, POLL_MS);
      } catch (e) {
        if (stop) return;
        const st = e instanceof ApiError ? e.status : 0;
        setError(st === 410 ? 'trackExpired' : st === 404 ? 'trackNotFound' : 'searchFailed');
        if (st !== 404 && st !== 410) timer = setTimeout(load, POLL_MS);
      }
    };
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [api, token]);

  const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale === 'en' ? 'en-CA' : 'fr-CA', { hour: '2-digit', minute: '2-digit' }) : '—');
  const tone = view?.status === 'delivered' ? colors.parcel : view && ENDED.includes(view.status) ? colors.danger : colors.brand;

  // Opened from a link inside the app: always a way back (the web page has the browser's).
  const bar = Platform.OS !== 'web' ? (
    <TopBar insetTop={insets.top} backLabel={locale === 'en' ? 'Back' : 'Retour'} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
  ) : null;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
    {bar}
    <Screen>
      <Segmented value={locale} onChange={setLocale} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      <Title sub={view?.sender_first_name ? `${s.trackFrom} ${view.sender_first_name}` : undefined}>📦 {s.trackTitle}</Title>
      {error ? <Banner tone={error === 'searchFailed' ? 'warn' : 'danger'} text={s[error]} /> : null}
      {!view && !error ? <ActivityIndicator color={colors.brand} /> : null}
      {view ? (
        <>
          <Card style={{ borderColor: tone, borderWidth: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: tone }} />
              <Text style={{ fontSize: 20, fontWeight: '800' }}>{s.trackStatus[view.status]}</Text>
            </View>
            {view.eta_sec != null ? <Text style={{ fontSize: 16 }}>{s.etaMinutes} {Math.max(1, Math.round(view.eta_sec / 60))} {s.minutes}</Text> : null}
            {['courier_assigned', 'on_the_way'].includes(view.status) ? <Text style={{ color: colors.muted }}>{view.stops_before ? `${s.timing.stopsBefore(view.stops_before)} ` : ''}{s.timing.estimate}</Text> : null}
            {view.recipient_first_name ? <Row label={s.trackFor} value={view.recipient_first_name} /> : null}
            {view.dropoff_address ? <Row label={s.to} value={view.dropoff_address} /> : null}
            {view.proof_method ? <Text style={{ color: colors.parcel, fontWeight: '700' }}>✓ {s.deliveredBy} {view.proof_method === 'photo' ? s.podPhoto : s.podPin}</Text> : null}
          </Card>
          {view.needs_pin ? <Banner text={s.trackPinReminder} /> : null}
          <MapPreview dropoff={view.dropoff} driver={view.courier_location} />
          <Card>
            <Row label={s.requested} value={time(view.timeline.requested_at)} />
            <Row label={s.tripStatus.picked_up} value={time(view.timeline.picked_up_at)} />
            {view.timeline.cancelled_at ? <Row label={s.tripStatus.cancelled} value={time(view.timeline.cancelled_at)} />
              : <Row label={s.tripStatus.completed} value={time(view.timeline.delivered_at)} />}
          </Card>
        </>
      ) : null}
    </Screen>
    </View>
  );
}
