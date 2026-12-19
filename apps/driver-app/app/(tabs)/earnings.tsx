import { Text } from 'react-native';
import { Screen } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { EarningsTab } from '@/src/earnings';
import { Payouts } from '@/src/payouts';

/** Earnings tab: totals, last 7 days, taxi vs deliveries, recent trips, then payouts (bank, tax numbers). */
export default function EarningsScreen() {
  const { driver } = useDriver();
  if (!driver) return <Screen><Text>…</Text></Screen>;
  return (
    <Screen>
      <EarningsTab />
      <Payouts />
    </Screen>
  );
}
