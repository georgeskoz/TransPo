import { useState } from 'react';
import { ApiError, errorText, type DriverProfile } from '@transpo/client';
import { Banner, Button, Card, Chip, FieldLabel, Screen, Title } from '@transpo/ui';
import { View } from 'react-native';
import { useDriver } from './driver-context';
import { SeatsPicker } from './seats';

type Vehicle = 'car' | 'suv_van' | 'ebike_scooter' | 'bicycle';

/** First run after sign-in: the driver picks taxi+delivery or delivery-only. Documents come next, in Sign-up. */
export function DriverSetup() {
  const { s, api, setDriver, signOut } = useDriver();
  const [cls, setCls] = useState<DriverProfile['driver_class']>('delivery_only');
  const [vehicle, setVehicle] = useState<Vehicle>('car');
  // Vans / 6+ seat vehicles: passenger seats, so they get parties of 5+. null = standard (4).
  const [seats, setSeats] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const vehicles: Vehicle[] = cls === 'taxi_and_delivery' ? ['car', 'suv_van'] : ['car', 'suv_van', 'ebike_scooter', 'bicycle'];

  async function create() {
    setBusy(true); setError(undefined);
    try {
      const withSeats = (vehicle === 'car' || vehicle === 'suv_van') && seats ? { passenger_seats: seats } : {};
      setDriver(await api.createDriver({ driver_class: cls, vehicle_type: vehicle, ...withSeats }));
    } catch (e) {
      setError(e instanceof ApiError ? errorText(e, s.lang) : s.authErrors.network);
    } finally { setBusy(false); }
  }

  return (
    <Screen>
      <Title>{s.driverSetupTitle}</Title>
      {error ? <Banner tone="danger" text={error} /> : null}
      <Card>
        <FieldLabel>{s.chooseClass}</FieldLabel>
        <View style={{ gap: 8 }}>
          <Chip label={s.deliveryOnly} hint={s.deliveryOnlyHint} selected={cls === 'delivery_only'} onPress={() => setCls('delivery_only')} />
          <Chip label={s.taxiAndDelivery} hint={s.taxiAndDeliveryHint} selected={cls === 'taxi_and_delivery'}
            onPress={() => { setCls('taxi_and_delivery'); if (vehicle === 'ebike_scooter' || vehicle === 'bicycle') setVehicle('car'); }} />
        </View>
      </Card>
      <Card>
        <FieldLabel>{s.vehicle}</FieldLabel>
        <View style={{ gap: 8 }}>
          {vehicles.map((v) => <Chip key={v} label={s[v]} selected={vehicle === v} onPress={() => setVehicle(v)} />)}
        </View>
      </Card>
      {vehicle === 'suv_van' ? (
        <Card>
          <FieldLabel>{s.seats}</FieldLabel>
          <SeatsPicker s={s} value={seats} onChange={setSeats} />
        </Card>
      ) : null}
      <View style={{ gap: 10 }}>
        <Button title={s.createProfile} onPress={create} loading={busy} />
        <Button title={s.signOut} variant="secondary" onPress={() => signOut()} />
      </View>
    </Screen>
  );
}
