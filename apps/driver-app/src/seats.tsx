import { useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Card, Chip, FieldLabel, colors } from '@transpo/ui';
import { ApiError, errorText, type Strings } from '@transpo/client';
import { useDriver } from './driver-context';

/** Passenger seat choices: standard car (4, stored as null) or a van / 6+ seat vehicle. */
const OPTIONS: (number | null)[] = [null, 5, 6, 7, 8];

export function SeatsPicker({ s, value, onChange }: { s: Strings; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.muted }}>{s.seatsHint}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {OPTIONS.map((n) => (
          <View key={n ?? 0} style={{ minWidth: '30%' }}>
            <Chip label={n == null ? s.seatsStandard : String(n)} selected={value === n} onPress={() => onChange(n)} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** Account tab: car and van drivers set their passenger seats (parties of 5+ go only to vehicles that fit them). */
export function SeatsCard() {
  const { s, api, locale, driver, setDriver } = useDriver();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'info' | 'danger'; text: string }>();
  if (!driver || (driver.vehicle_type !== 'car' && driver.vehicle_type !== 'suv_van')) return null;
  async function pick(n: number | null) {
    if (busy || !driver) return;
    setBusy(true); setMsg(undefined);
    try {
      const r = await api.setSeats(n);
      setDriver({ ...driver, passenger_seats: r.passenger_seats });
      setMsg({ tone: 'info', text: s.seatsSaved });
    } catch (e) {
      setMsg({ tone: 'danger', text: e instanceof ApiError ? errorText(e, locale) : s.authErrors.network });
    } finally { setBusy(false); }
  }
  return (
    <Card>
      <FieldLabel>{s.seats}</FieldLabel>
      <SeatsPicker s={s} value={driver.passenger_seats ?? null} onChange={pick} />
      {msg ? <Banner tone={msg.tone} text={msg.text} /> : null}
    </Card>
  );
}
