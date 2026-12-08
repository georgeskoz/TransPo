import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Button, Card, Row, Screen, Segmented, colors } from '@transpo/ui';
import { ApiError, money, type DriverMode } from '@transpo/client';
import { useDriver } from '@/src/driver-context';

const OFFER_SECONDS = 15;

export default function HomeScreen() {
  const { s, api, driver, setDriver, locale } = useDriver();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState<{ kind: 'taxi' | 'parcel'; from: string; to: string; eta: number; payout: number; left: number }>();

  // Demo: simulate a timed offer a few seconds after going online.
  useEffect(() => {
    if (!api.demo || !driver || driver.active_mode === 'offline') { setOffer(undefined); return; }
    const kind = driver.active_mode === 'parcel' ? 'parcel' : 'taxi';
    const t = setTimeout(() => setOffer({ kind, from: 'Rideau Centre', to: kind === 'taxi' ? 'Ottawa Airport (YOW)' : 'Lansdowne Park', eta: 4, payout: kind === 'taxi' ? 2283 : 1180, left: OFFER_SECONDS }), 3000);
    return () => clearTimeout(t);
  }, [api.demo, driver?.active_mode]);

  useEffect(() => {
    if (!offer) return;
    if (offer.left <= 0) { setOffer(undefined); return; }
    const t = setTimeout(() => setOffer((o) => (o ? { ...o, left: o.left - 1 } : o)), 1000);
    return () => clearTimeout(t);
  }, [offer]);

  if (!driver) return <Screen><Text>…</Text></Screen>;

  const taxiLocked = !driver.can_drive_taxi;
  const lockReason = driver.driver_class === 'delivery_only' ? s.taxiLockedDelivery : s.taxiLockedPending;

  async function choose(mode: DriverMode) {
    if (!driver) return;
    setBusy(true); setNotice(undefined);
    try {
      const r = await api.setMode(mode);
      setDriver({ ...driver, active_mode: r.active_mode });
    } catch (e) {
      // The API (and the database) refuse taxi for delivery-only or unverified drivers.
      setNotice(e instanceof ApiError && e.status === 403 ? `${s.taxiLocked}. ${lockReason}` : (e as Error).message);
    } finally { setBusy(false); }
  }

  const statusTone = driver.status === 'approved' ? colors.parcel : driver.status === 'suspended' ? colors.danger : colors.taxi;

  return (
    <Screen>
      {api.demo ? <Banner text={s.demoMode} /> : null}
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: statusTone }} />
          <Text style={{ fontSize: 16, fontWeight: '700' }}>{s.status}: {s[driver.status]}</Text>
        </View>
        <Segmented<DriverMode>
          value={driver.active_mode}
          onChange={choose}
          onLockedPress={() => setNotice(`${s.taxiLocked}. ${lockReason}`)}
          options={[
            { value: 'offline', label: s.offline, accent: colors.muted },
            { value: 'parcel', label: s.parcel, accent: colors.parcel, locked: !driver.can_deliver_parcel },
            { value: 'taxi', label: s.taxi, accent: colors.taxi, locked: taxiLocked },
            { value: 'both', label: s.both, locked: taxiLocked || !driver.can_deliver_parcel },
          ]}
        />
        {busy ? <Text style={{ color: colors.muted }}>…</Text> : null}
      </Card>

      {notice ? <Banner tone="warn" text={notice} /> : null}

      {offer ? (
        <Card style={{ borderColor: offer.kind === 'taxi' ? colors.taxi : colors.parcel, borderWidth: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 20, fontWeight: '800' }}>{offer.kind === 'taxi' ? `🚕 ${s.taxi}` : `📦 ${s.parcel}`}</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: offer.left <= 5 ? colors.danger : colors.ink }}>{offer.left}s</Text>
          </View>
          <Row label={s.from} value={offer.from} />
          <Row label={s.to} value={offer.to} />
          <Row label="ETA" value={`${offer.eta} min`} />
          <Row strong label={s.earnings} value={money(offer.payout, locale)} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 2 }}><Button variant="secondary" title={s.decline} onPress={() => setOffer(undefined)} /></View>
            <View style={{ flex: 3 }}><Button title={s.accept} onPress={() => setOffer(undefined)} /></View>
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}
