-- Pickup timing and vehicle size rules (Mr. Kozah 2026-12-15). See packages/dispatch/src/pickup-rules.ts.
--
-- Late driver: the clock runs from acceptance (chained ride: from the drop-off before it) to "Arrived".
-- Past delay_warn_min (12) the trip is flagged late and the rider may take another driver or cancel at no
-- charge; past delay_alert_min (15) it is flagged again. No-show: the driver waits no_show_wait_min (5)
-- after "Arrived" before ending the trip as a no-show. Per market in Paramètres.
ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS pickup_rules JSONB NOT NULL
  DEFAULT '{"delay_warn_min": 12, "delay_alert_min": 15, "no_show_wait_min": 5}';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection', 'rider_alerts', 'dispatch', 'pickup_rules'));

-- When the driver accepted (reset at every match) and when the drive to the pickup started (chained
-- ride: when the ride before it ended). arrived_at = "Arrived at pickup".
ALTER TABLE trips ADD COLUMN IF NOT EXISTS matched_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS transit_started_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ;
-- Late flag: 0 on time, 1 past the first threshold, 2 past the second. Kept after the trip ends so staff
-- see which drivers were late; delay_flagged_at = first time it went late.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS delay_level SMALLINT NOT NULL DEFAULT 0 CHECK (delay_level BETWEEN 0 AND 2);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS delay_flagged_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_trips_in_transit ON trips (transit_started_at) WHERE status = 'matched';

-- Party size the rider booked for (null = not asked, a standard party). 5+ needs a larger vehicle.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passengers SMALLINT CHECK (passengers BETWEEN 1 AND 8);
-- Passenger seats of the driver's vehicle, declared at sign-up or in car details (vans, 6+ seats).
-- null = standard car (4).
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS passenger_seats SMALLINT CHECK (passenger_seats BETWEEN 1 AND 8);
