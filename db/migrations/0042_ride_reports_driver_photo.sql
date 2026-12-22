-- Ride reports, driver photo and missed rides (Mr. Kozah 2026-12-21).
--  * trip_reports: a rider reports the driver of a ride, or a driver the customer (behaviour, safety, fare...),
--    with their own words. Read and followed up by staff in the portal (/reports); the other side never sees it.
--  * drivers.photo_storage_key: the driver's picture, set by admins only, shown to the rider once the driver accepts.
-- Missed rides need no table: driver_offers (0017) already keeps every offer the driver let go or declined.
CREATE TABLE IF NOT EXISTS trip_reports (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id       UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    reported_by   TEXT NOT NULL CHECK (reported_by IN ('rider', 'driver')),
    reporter_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- The driver on the ride when it was reported (kept if the ride later changes hands).
    driver_id     UUID REFERENCES drivers(id) ON DELETE SET NULL,
    category      TEXT NOT NULL CHECK (category ~ '^[a-z_]{2,40}$'),
    -- Erased with the reporter's account.
    message       TEXT CHECK (char_length(message) <= 1000),
    status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved')),
    staff_note    TEXT CHECK (char_length(staff_note) <= 2000),
    handled_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    handled_at    TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trip_reports_trip ON trip_reports (trip_id, reported_by);
CREATE INDEX IF NOT EXISTS idx_trip_reports_status ON trip_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trip_reports_driver ON trip_reports (driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trip_reports_reporter ON trip_reports (reporter_id);

ALTER TABLE drivers ADD COLUMN IF NOT EXISTS photo_storage_key TEXT;
