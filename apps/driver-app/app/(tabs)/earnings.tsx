import { Text } from 'react-native';
import { Screen } from '@transpo/ui';
import { useDriver } from '@/src/driver-context';
import { EarningsTab } from '@/src/earnings';
import { PayoutSummary } from '@/src/payout-setup';

/** Earnings tab: totals, last 7 days, taxi vs deliveries, recent trips, then a payouts line that opens Menu > Payouts (tax numbers are in Menu > Tax info). */
export default function EarningsScreen() {
  const { driver } = useDriver();
  if (!driver) return <Screen><Text>…</Text></Screen>;
  return (
    <Screen>
      <EarningsTab />
      <PayoutSummary />
    </Screen>
  );
}
