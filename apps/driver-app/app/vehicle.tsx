import { Screen } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { VehicleCard } from '@/src/vehicle';
import { SeatsCard } from '@/src/seats';

/** Menu > Vehicle: the taxi registered for Quebec (plate, make, model) and passenger seats. */
export default function VehicleScreen() {
  const { api, driver } = useDriver();
  const taxi = driver?.driver_class === 'taxi_and_delivery';
  return (
    <Screen>
      {taxi && !api.demo ? <VehicleCard /> : null}
      {taxi ? <SeatsCard /> : null}
    </Screen>
  );
}
