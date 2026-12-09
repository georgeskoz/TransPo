-- Taxi trips are charged on the meter (the price at booking is an estimate); parcels keep upfront prices.

-- When the driver started the meter (taxi: "start trip"; parcel: picked up).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
-- The meter check at drop-off: the phone's reading, the server's GPS-trail reading, the reading
-- charged and why ({"source": "device" | "device_adjusted" | "device_unverified" | "trail" | "none", ...}).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS meter JSONB;
-- Taxi trips are metered taxis from now on. Old 'ptc' (upfront) taxi bookings keep their label.
ALTER TABLE trips ALTER COLUMN operator_type SET DEFAULT 'taxi';

-- A second charge when the meter ends above the card hold: kind 'fare_extra', same card.
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_kind_check;
ALTER TABLE payments ADD CONSTRAINT payments_kind_check CHECK (kind IN ('fare', 'fare_extra', 'tip'));
