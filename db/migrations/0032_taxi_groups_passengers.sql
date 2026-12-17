-- Several taxis in one order (Mr. Kozah 2026-12-17): the rider asks for N taxis for the same trip.
-- Each taxi is its own trip (own driver, meter, card hold, receipt); they share group_id, and
-- group_seq is the taxi's number in the order (1..N). How many a rider may order at once is per
-- market: market_settings.pickup_rules.max_taxis (default 3, 1 = off).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS group_id UUID;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS group_seq SMALLINT;
CREATE INDEX IF NOT EXISTS trips_group_idx ON trips (group_id) WHERE group_id IS NOT NULL;

-- Double-tap guard: the app sends one client_ref per "Confirm" press; the same press sent twice
-- gives back the trips already booked instead of new taxis.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS client_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS trips_client_ref_idx ON trips (customer_id, client_ref, COALESCE(group_seq, 1)) WHERE client_ref IS NOT NULL;

-- Taxi ordered for someone else: who rides. The orderer (customer_id) pays and keeps the receipt;
-- the passenger gets texts (driver, car, plate) and the driver sees and can call this number.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passenger_name TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passenger_phone TEXT;
