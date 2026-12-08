-- Live GPS and push notifications (v0.4)

-- Expo push tokens, one row per device. A token belongs to the signed-in session that registered it,
-- so signing out (session revoked) stops notifications to that device. Registering the same device
-- under another account moves the token.
CREATE TABLE push_tokens (
    token        TEXT PRIMARY KEY,               -- ExponentPushToken[...]
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id   UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    app_role     TEXT NOT NULL CHECK (app_role IN ('rider', 'driver')),
    platform     TEXT CHECK (platform IN ('ios', 'android', 'web')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Set when Expo reports DeviceNotRegistered (app uninstalled or notifications turned off).
    disabled_at  TIMESTAMPTZ
);
CREATE INDEX push_tokens_user_idx ON push_tokens (user_id, app_role) WHERE disabled_at IS NULL;

-- Driver GPS trail while carrying a trip (sampled: roughly one point every 10 s / 20 m).
-- Used for the rider's map after a reconnect, support disputes and distance audits.
CREATE TABLE trip_locations (
    id           BIGSERIAL PRIMARY KEY,
    trip_id      UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    driver_id    UUID NOT NULL REFERENCES drivers(id),
    point        GEOGRAPHY(Point, 4326) NOT NULL,
    heading      REAL,
    speed_kmh    REAL,
    accuracy_m   REAL,
    recorded_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX trip_locations_trip_idx ON trip_locations (trip_id, recorded_at);
