-- Driver records for the admin portal's driver page: what happened to each driver account and who did it,
-- staff notes, every trip offer and the driver's answer, and riders' ratings of finished trips.

-- Audit trail of one driver: staff actions (status, account, documents, car, tax setting, notes) and
-- the sign-up itself. Kept even if the staff member is later removed.
CREATE TABLE IF NOT EXISTS driver_events (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    driver_id      UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    staff_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    kind           TEXT NOT NULL CHECK (kind IN (
                     'status', 'account_disabled', 'account_enabled', 'document_verified', 'document_rejected',
                     'vehicle_verified', 'vehicle_struck_off', 'tax_remitter', 'note')),
    -- e.g. {"from": "pending_review", "to": "approved"} or {"permit_type": "saaq_class_4c"}
    detail         JSONB NOT NULL DEFAULT '{}',
    -- A reason given by staff, or the text of a note.
    note           TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_driver_events_driver ON driver_events (driver_id, created_at DESC);

-- Every trip offered to a driver and the answer: the acceptance rate on the driver page.
CREATE TABLE IF NOT EXISTS driver_offers (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id      UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    driver_id    UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    result       TEXT NOT NULL CHECK (result IN ('accepted', 'declined', 'timeout')),
    offered_at   TIMESTAMPTZ NOT NULL,
    answered_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_driver_offers_driver ON driver_offers (driver_id, offered_at DESC);

-- The rider's rating of a finished trip (1 to 5 stars, optional comment), once per trip.
CREATE TABLE IF NOT EXISTS trip_ratings (
    trip_id     UUID PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
    rider_id    UUID NOT NULL REFERENCES users(id),
    driver_id   UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    stars       SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment     TEXT CHECK (char_length(comment) <= 500),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trip_ratings_driver ON trip_ratings (driver_id, created_at DESC);

-- Who cancelled a trip: the rider or staff (drivers can't cancel; payment failures cancel before any driver).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS cancelled_by TEXT CHECK (cancelled_by IN ('rider', 'staff', 'system'));
