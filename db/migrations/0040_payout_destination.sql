-- Driver app Payouts screen (Mr. Kozah 2026-12-20): show where the driver's money goes.
-- Drivers add a bank account or a debit card (non-prepaid Visa/Mastercard debit from a Canadian bank)
-- in Stripe's own form; credit cards can't receive payouts. We keep only what Stripe shows back
-- (kind, bank or card brand, last 4 digits), never the account or card number.
--   payout_destination: {"kind": "bank_account" | "card", "name": "TD" | "Visa", "last4": "1234"} or null.
ALTER TABLE driver_payout_accounts ADD COLUMN IF NOT EXISTS payout_destination jsonb;
