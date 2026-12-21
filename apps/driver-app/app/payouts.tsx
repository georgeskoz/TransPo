import { Screen } from '@transpo/ui';
import { PayoutSetup } from '@/src/payout-setup';

/** Menu > Payouts: bank account or debit card (through Stripe), where the money goes, what was paid. */
export default function PayoutsScreen() {
  return <Screen><PayoutSetup /></Screen>;
}
