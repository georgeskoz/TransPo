-- Taxi rides paid in cash to the driver (meter "Cash" at drop-off).
--  * payment_method: 'card' (paid in the app) or 'cash' (paid to the driver). NULL on older trips = card.
--  * cash_collected_cents: what the driver says they collected (the meter total by default; more = cash tip).
-- The card hold is released, the receipt shows the meter fare, and TransPo's fee (platform_fee_cents)
-- is owed by the driver: no transfer is made for a cash ride.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS payment_method TEXT CHECK (payment_method IN ('card', 'cash'));
ALTER TABLE trips ADD COLUMN IF NOT EXISTS cash_collected_cents INT CHECK (cash_collected_cents >= 0);
