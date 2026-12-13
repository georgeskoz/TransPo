-- Why trips get cancelled. Riders pick a reason when they cancel; drivers can now cancel too, with a reason.
-- A driver's cancel either ends the trip (rider no-show, rider asked, unsafe) or sends it back to dispatch,
-- so one trip can have several rows. No fee is charged for any reason.
CREATE TABLE IF NOT EXISTS trip_cancellations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id       UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    cancelled_by  TEXT NOT NULL CHECK (cancelled_by IN ('rider', 'driver')),
    -- The driver who had the trip at that moment (kept even after the trip goes to someone else).
    driver_id     UUID REFERENCES drivers(id) ON DELETE SET NULL,
    trip_status   TEXT NOT NULL,
    reason        TEXT NOT NULL CHECK (reason ~ '^[a-z_]{2,40}$'),
    note          TEXT CHECK (char_length(note) <= 500),
    outcome       TEXT NOT NULL CHECK (outcome IN ('cancelled', 'redispatched')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trip_cancellations_trip ON trip_cancellations (trip_id, created_at);
CREATE INDEX IF NOT EXISTS idx_trip_cancellations_driver ON trip_cancellations (driver_id, created_at DESC);

-- Drivers can cancel now.
ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_cancelled_by_check;
ALTER TABLE trips ADD CONSTRAINT trips_cancelled_by_check CHECK (cancelled_by IN ('rider', 'driver', 'staff', 'system'));
