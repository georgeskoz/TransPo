import { useState } from 'react';
import { router } from 'expo-router';
import { Switch, Text, View } from 'react-native';
import { Banner, Button, Card, Label, Screen, Segmented, colors } from '@transpo/ui';
import { ApiError, MIN_RIDER_RATING_CHOICES, errorText, type DriverMode, type DriverPreferences } from '@transpo/client';
import { useDriver } from '@/src/driver-context';
import { needsInspection } from '@/src/inspection-status';

type Work = Exclude<DriverMode, 'offline'>;
const DEFAULT_MIN = 4.5;

/**
 * Preferences (Menu > Preferences, or Options on Home): which services the driver works (what GO goes
 * online as; changed at once when online), accept cash, and what dispatch honours: pets, extra cargo and a minimum customer rating.
 */
export default function PreferencesScreen() {
  const { s, api, locale, driver, setDriver, workMode, setWorkMode, keepAwake, setKeepAwake } = useDriver();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!driver) return <Screen><Text>…</Text></Screen>;

  const online = driver.active_mode !== 'offline';
  const taxiLocked = !driver.can_drive_taxi;
  const allowed: Work = !taxiLocked && driver.can_deliver_parcel ? 'both' : !taxiLocked ? 'taxi' : 'parcel';
  const work: Work = online ? (driver.active_mode as Work) : workMode ?? allowed;
  const acceptCash = driver.accept_cash !== false;
  const minRating = driver.min_rider_rating ?? null;
  const pets = driver.accept_pets !== false;
  const cargo = driver.accept_extra_cargo !== false;
  const filtering = !acceptCash || minRating != null || (driver.can_drive_taxi && (!pets || !cargo));

  async function pickWork(m: Work) {
    setError(undefined);
    if (!online) { setWorkMode(m); return; }
    setBusy(true);
    try {
      const r = await api.setMode(m);
      setDriver({ ...driver!, active_mode: r.active_mode });
      if (r.active_mode !== 'offline') setWorkMode(r.active_mode);
    } catch (e) {
      // Inspection due: do it now, then the switch happens by itself.
      if (needsInspection(e)) { router.push(`/inspection?go=${m}`); return; }
      setError(e instanceof ApiError && (e.code === 'taxi_not_permitted' || e.code === 'taxi_not_approved') ? s.prefsLockedTaxi : errorText(e, locale));
    } finally { setBusy(false); }
  }

  async function save(p: Partial<DriverPreferences>) {
    setBusy(true); setError(undefined);
    // The switch moves at once; the server confirms (or it moves back).
    const before = driver!;
    setDriver({ ...before, ...p });
    try {
      const r = await api.setPreferences(p);
      setDriver({ ...before, ...r });
    } catch (e) { setDriver(before); setError(errorText(e, locale)); } finally { setBusy(false); }
  }

  return (
    <Screen>
      {filtering ? <Banner tone="warn" text={s.prefsFiltering} /> : null}

      <Card>
        <Label>{s.prefsServices}</Label>
        <Text style={{ color: colors.muted }}>{s.prefsServicesHint}</Text>
        <Segmented<Work>
          value={work}
          onChange={(m) => { void pickWork(m); }}
          onLockedPress={() => setError(s.prefsLockedTaxi)}
          options={[
            { value: 'parcel', label: s.parcel, accent: colors.parcel, locked: !driver.can_deliver_parcel },
            { value: 'taxi', label: s.taxi, accent: colors.taxi, locked: taxiLocked },
            { value: 'both', label: s.both, locked: taxiLocked || !driver.can_deliver_parcel },
          ]}
        />
      </Card>

      <Card>
        <Label>{s.prefsFilters}</Label>
        {driver.can_drive_taxi ? (
          <PrefSwitch title={s.prefsAcceptCash} hint={s.prefsAcceptCashHint} value={acceptCash} disabled={busy}
            onChange={(v) => { void save({ accept_cash: v }); }} />
        ) : null}
        {driver.can_drive_taxi ? (
          <>
            <PrefSwitch title={s.prefsPets} hint={s.prefsPetsHint} value={pets} disabled={busy}
              onChange={(v) => { void save({ accept_pets: v }); }} />
            <PrefSwitch title={s.prefsCargo} hint={s.prefsCargoHint} value={cargo} disabled={busy}
              onChange={(v) => { void save({ accept_extra_cargo: v }); }} />
          </>
        ) : null}
        <PrefSwitch title={s.prefsMinRating} hint={s.prefsMinRatingHint} value={minRating != null} disabled={busy}
          onChange={(v) => { void save({ min_rider_rating: v ? DEFAULT_MIN : null }); }} />
        {minRating != null ? (
          <Segmented<string>
            value={minRating.toFixed(1)}
            onChange={(v) => { void save({ min_rider_rating: Number(v) }); }}
            options={MIN_RIDER_RATING_CHOICES.map((n) => ({ value: n.toFixed(1), label: `${n.toLocaleString(locale === 'fr' ? 'fr-CA' : 'en-CA', { minimumFractionDigits: 1 })} ★` }))}
          />
        ) : null}
      </Card>

      <Card>
        <Label>{s.prefsScreen}</Label>
        <PrefSwitch title={s.prefsKeepAwake} hint={s.prefsKeepAwakeHint} value={keepAwake} onChange={setKeepAwake} />
      </Card>

      {error ? <Banner tone="danger" text={error} /> : null}
      {filtering ? (
        <Button variant="secondary" title={s.prefsReset} disabled={busy} onPress={() => { void save({ accept_cash: true, min_rider_rating: null, accept_pets: true, accept_extra_cargo: true }); }} />
      ) : null}
    </Screen>
  );
}

function PrefSwitch({ title, hint, value, onChange, disabled }: { title: string; hint: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{title}</Text>
        <Text style={{ color: colors.muted }}>{hint}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={title} trackColor={{ true: colors.parcel, false: colors.line }} />
    </View>
  );
}
