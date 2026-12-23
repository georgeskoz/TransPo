import { Text, View } from 'react-native';
import { Screen } from '@transpo/ui';
import { OnlineBar } from '@/src/menu-row';
import { useDriver } from '@/src/driver-context';
import { EarningsTab } from '@/src/earnings';
import { PayoutSummary } from '@/src/payout-setup';

/** Earnings tab: a day, week, month or year of earnings, then a payouts line that opens Menu > Payouts (tax numbers are in Menu > Tax info). */
export default function EarningsScreen() {
  const { driver } = useDriver();
  if (!driver) return <Screen><Text>…</Text></Screen>;
  return (
    <View style={{ flex: 1 }}>
      <OnlineBar />
      <Screen>
        <EarningsTab />
        <PayoutSummary />
      </Screen>
    </View>
  );
}
