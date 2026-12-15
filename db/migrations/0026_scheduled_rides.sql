-- Book a ride for later (Mr. Kozah 2026-12-15). trips.scheduled_for existed but nothing dispatched those trips.
-- Per market (Paramètres, market_settings.scheduling):
--   lead_min           offers to drivers start this many minutes before the pickup time (60, Mr. Kozah: at least an hour)
--   min_ahead_min      earliest booking: this many minutes from now (60)
--   max_days           latest booking: this many days ahead (30)
--   reminder_min       rider reminder this many minutes before the pickup (90, before the offers start)
--   arrive_buffer_min  "arrive by" bookings: pickup = arrival - trip time - this margin (30), rounded down to 5 min
ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS scheduling JSONB NOT NULL
  DEFAULT '{"lead_min": 60, "min_ahead_min": 60, "max_days": 30, "reminder_min": 90, "arrive_buffer_min": 30}';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection', 'rider_alerts', 'dispatch', 'pickup_rules', 'scheduling'));

-- When dispatch starts for a booked ride (scheduled_for - lead), when it did, when the rider was reminded,
-- a driver staff picked ahead of time, and the staff member who booked it (phone bookings).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS dispatch_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS preassigned_driver_id UUID REFERENCES drivers(id) ON DELETE SET NULL;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS booked_by UUID REFERENCES users(id);
-- "I want to be there at": the arrival time the rider asked for (pickup was worked out from it).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrive_by TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_trips_scheduled_due ON trips (dispatch_at) WHERE status = 'requested' AND dispatched_at IS NULL AND scheduled_for IS NOT NULL;

-- Staff actions on booked rides, kept in the trip's history.
ALTER TABLE trip_staff_actions DROP CONSTRAINT IF EXISTS trip_staff_actions_action_check;
ALTER TABLE trip_staff_actions ADD CONSTRAINT trip_staff_actions_action_check
  CHECK (action IN ('assign', 'redispatch', 'cancel', 'book', 'reschedule', 'preassign', 'dispatch_now'));
