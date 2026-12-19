import { Screen } from '@transpo/ui';
import { Payouts } from '@/src/payouts';

/** Menu > Payouts: bank account (Stripe) and what was sent. */
export default function PayoutsScreen() {
  return <Screen><Payouts tax={false} /></Screen>;
}
