-- Manual dispatch by staff in the admin portal: send a trip to a chosen driver, search again
-- for another driver, or cancel for the rider. Every action is kept with who did it and why.
CREATE TABLE trip_staff_actions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id         UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    staff_user_id   UUID REFERENCES users(id),
    action          TEXT NOT NULL CHECK (action IN ('assign', 'redispatch', 'cancel')),
    from_driver_id  UUID REFERENCES drivers(id),
    to_driver_id    UUID REFERENCES drivers(id),
    reason          TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_trip_staff_actions_trip ON trip_staff_actions (trip_id, created_at);
