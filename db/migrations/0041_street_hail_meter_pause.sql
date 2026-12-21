-- Street hails, meter pause and tip on the pay page (Mr. Kozah 2026-12-21).
--
-- Street hail: a passenger who waves the taxi down in the street, with no TransPo account. The driver
-- starts the ride from the Meter tab; it is a normal metered taxi trip with no customer:
--   * trips.customer_id becomes NULL-able (NULL = street hail; every app booking still has one).
--   * trips.street_hail marks it, for staff lists and reports.
--   * trips.pay_token: the secret in the link / QR code the driver shows at the end, which opens the
--     pay page (card, Apple Pay, Google Pay with an optional tip) and, after payment, the receipt.
--   * trips.receipt_contact: where the passenger asked for the receipt link ({"email": ...} or {"phone": ...}).
-- Paid by card through the pay page: one Stripe Checkout session per attempt; the payment row keeps its id
-- and the tip the passenger picked on the page.
--
-- Meter pause: the driver can freeze the meter (no distance and no waiting counted), e.g. a breakdown or
-- a stop the passenger should not pay for. trips.meter_pauses keeps each pause [{"from": ms, "to": ms}].
ALTER TABLE trips ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS street_hail BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS pay_token TEXT UNIQUE;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS receipt_contact JSONB;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS meter_pauses JSONB;
-- Only a street hail may have no customer.
ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_customer_or_street_hail;
ALTER TABLE trips ADD CONSTRAINT trips_customer_or_street_hail CHECK (customer_id IS NOT NULL OR street_hail);
CREATE INDEX IF NOT EXISTS idx_trips_street_hail ON trips (driver_id, completed_at DESC) WHERE street_hail;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS stripe_checkout_session_id TEXT UNIQUE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS checkout_tip_cents INT;
