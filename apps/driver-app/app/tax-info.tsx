import { Screen } from '@transpo/ui';
import { Payouts } from '@/src/payouts';

/** Menu > Tax info: who remits GST/QST on the driver's rides, and their GST/HST and QST numbers. */
export default function TaxInfoScreen() {
  return <Screen><Payouts payout={false} /></Screen>;
}
