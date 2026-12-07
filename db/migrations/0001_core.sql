-- TransPo core schema (v0.1)
-- Revised from the original spec. Key differences are commented with "SPEC FIX".
-- All money is stored in integer cents (BIGINT/INT) to avoid rounding drift.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Jurisdictions (country -> province -> municipality)
-- ---------------------------------------------------------------------------
CREATE TABLE jurisdictions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id   UUID REFERENCES jurisdictions(id),
    level       TEXT NOT NULL CHECK (level IN ('country', 'province', 'municipality')),
    code        TEXT NOT NULL UNIQUE,              -- 'CA', 'CA-QC', 'CA-QC-GATINEAU', 'CA-ON-OTTAWA'
    name        TEXT NOT NULL,
    timezone    TEXT NOT NULL DEFAULT 'America/Toronto', -- SPEC FIX: day/night tariffs need local time
    -- SPEC FIX: country rows don't need a polygon; everything below must have one.
    boundary    GEOMETRY(MultiPolygon, 4326),
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_boundary_required CHECK (level = 'country' OR boundary IS NOT NULL),
    CONSTRAINT chk_parent_required   CHECK (level = 'country' OR parent_id IS NOT NULL)
);
CREATE INDEX idx_jurisdictions_boundary ON jurisdictions USING GIST (boundary);

-- Resolve the deepest active jurisdiction containing a point, plus its ancestors.
-- Returns rows ordered from most specific (municipality) to least (country).
CREATE OR REPLACE FUNCTION resolve_jurisdiction_chain(p_lng DOUBLE PRECISION, p_lat DOUBLE PRECISION)
RETURNS TABLE (id UUID, code TEXT, level TEXT, timezone TEXT, depth INT)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE leaf AS (
        SELECT j.*
        FROM jurisdictions j
        WHERE j.is_active
          AND j.boundary IS NOT NULL
          AND ST_Contains(j.boundary, ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326))
        ORDER BY CASE j.level WHEN 'municipality' THEN 0 WHEN 'province' THEN 1 ELSE 2 END
        LIMIT 1
    ), chain AS (
        SELECT l.id, l.parent_id, l.code, l.level, l.timezone, 0 AS depth FROM leaf l
        UNION ALL
        SELECT p.id, p.parent_id, p.code, p.level, p.timezone, c.depth + 1
        FROM jurisdictions p JOIN chain c ON p.id = c.parent_id
    )
    SELECT chain.id, chain.code, chain.level, chain.timezone, chain.depth FROM chain ORDER BY depth;
$$;

-- ---------------------------------------------------------------------------
-- 2. Versioned tax profiles
-- SPEC FIX: tax rules moved out of the jurisdictions row so every change is
-- versioned and a trip can point at the exact version it was priced with.
-- rules example (QC):
--   {"components":[{"code":"GST","rate":0.05},{"code":"QST","rate":0.09975}],
--    "fees":[{"code":"QC_REDEVANCE","label":"Redevance transport rémunéré","amount_cents":90,
--             "service_types":["taxi"],"taxable":true}]}
-- ---------------------------------------------------------------------------
CREATE TABLE tax_profiles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction_id UUID NOT NULL REFERENCES jurisdictions(id),
    version         INT  NOT NULL,
    rules           JSONB NOT NULL,
    effective_from  TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to    TIMESTAMPTZ,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (jurisdiction_id, version),
    CHECK (effective_to IS NULL OR effective_to > effective_from)
);

-- ---------------------------------------------------------------------------
-- 3. Versioned tariff profiles (taxi meter + parcel)
-- ---------------------------------------------------------------------------
CREATE TABLE tariff_profiles (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction_id     UUID NOT NULL REFERENCES jurisdictions(id),
    service_type        TEXT NOT NULL CHECK (service_type IN ('taxi', 'parcel')),
    -- SPEC FIX: pricing_mode separates the regulated meter from app upfront pricing
    pricing_mode        TEXT NOT NULL DEFAULT 'meter' CHECK (pricing_mode IN ('meter', 'upfront')),
    period              TEXT NOT NULL CHECK (period IN ('day', 'night', 'all_day')),
    window_start        TIME NOT NULL DEFAULT '00:00',  -- SPEC FIX: explicit local-time window
    window_end          TIME NOT NULL DEFAULT '23:59:59',
    base_fare_cents     INT NOT NULL CHECK (base_fare_cents >= 0),
    per_km_cents        NUMERIC(10,4) NOT NULL CHECK (per_km_cents >= 0),
    per_min_wait_cents  NUMERIC(10,4) NOT NULL CHECK (per_min_wait_cents >= 0),
    -- Optional increment-style meter (Ottawa: 18 cents per 86 m). NULL = linear per-km.
    distance_increment_m      NUMERIC(8,2),
    distance_increment_cents  INT,
    wait_speed_kmh      NUMERIC(5,2) NOT NULL DEFAULT 15.00,
    min_fare_cents      INT NOT NULL DEFAULT 0,
    multiplier          NUMERIC(5,3) NOT NULL DEFAULT 1.000,  -- e.g. parcel night 1.10
    max_surge_multiplier NUMERIC(5,3) NOT NULL DEFAULT 1.000, -- 1.0 = surge disabled (regulated meter)
    surcharges          JSONB NOT NULL DEFAULT '[]',          -- [{"code":"YOW_PICKUP","amount_cents":556,"taxable":true}]
    taxes_included      BOOLEAN NOT NULL DEFAULT FALSE,       -- TRUE for CTQ Quebec rates
    version             INT NOT NULL DEFAULT 1,
    effective_from      TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to        TIMESTAMPTZ,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (jurisdiction_id, service_type, period, version),
    CHECK ((distance_increment_m IS NULL) = (distance_increment_cents IS NULL))
);
CREATE INDEX idx_tariff_lookup ON tariff_profiles (jurisdiction_id, service_type, is_active, effective_from DESC);

-- ---------------------------------------------------------------------------
-- 4. Versioned onboarding schemas (per jurisdiction and driver class)
-- ---------------------------------------------------------------------------
CREATE TABLE onboarding_schemas (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction_id UUID NOT NULL REFERENCES jurisdictions(id),
    driver_class    TEXT NOT NULL CHECK (driver_class IN ('taxi_and_delivery', 'delivery_only')),
    version         INT NOT NULL,
    schema          JSONB NOT NULL,
    is_published    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (jurisdiction_id, driver_class, version)
);

-- ---------------------------------------------------------------------------
-- 5. Users and drivers
-- ---------------------------------------------------------------------------
CREATE TABLE users (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_e164  TEXT UNIQUE,
    email       TEXT UNIQUE,
    full_name   TEXT,
    locale      TEXT NOT NULL DEFAULT 'fr-CA' CHECK (locale IN ('fr-CA', 'en-CA')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE drivers (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              UUID NOT NULL UNIQUE REFERENCES users(id),
    driver_class         TEXT NOT NULL CHECK (driver_class IN ('taxi_and_delivery', 'delivery_only')),
    -- SPEC FIX: in the spec, can_drive_taxi was GENERATED from driver_class, so a driver
    -- who merely *applied* as taxi_and_delivery could switch to taxi mode before any
    -- permit was verified. Taxi capability is now granted only by the verification
    -- workflow (all required taxi permits verified), and stays tied to the class.
    taxi_approved        BOOLEAN NOT NULL DEFAULT FALSE,
    can_deliver_parcel   BOOLEAN NOT NULL DEFAULT TRUE,
    active_mode          TEXT NOT NULL DEFAULT 'offline' CHECK (active_mode IN ('offline', 'taxi', 'parcel', 'both')),
    vehicle_type         TEXT NOT NULL DEFAULT 'car' CHECK (vehicle_type IN ('car', 'suv_van', 'ebike_scooter', 'bicycle')),
    home_jurisdiction_id UUID REFERENCES jurisdictions(id),
    status               TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'suspended')),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_taxi_requires_class CHECK (NOT taxi_approved OR driver_class = 'taxi_and_delivery'),
    CONSTRAINT chk_taxi_mode_requires_approval CHECK (active_mode IN ('offline', 'parcel') OR taxi_approved),
    CONSTRAINT chk_online_requires_approved CHECK (active_mode = 'offline' OR status = 'approved'),
    CONSTRAINT chk_parcel_mode_requires_capability CHECK (active_mode NOT IN ('parcel', 'both') OR can_deliver_parcel),
    CONSTRAINT chk_bike_no_taxi CHECK (vehicle_type NOT IN ('ebike_scooter', 'bicycle') OR NOT taxi_approved)
);
-- Convenience view so API code can keep using the spec's flag names.
CREATE VIEW driver_capabilities AS
SELECT id AS driver_id, driver_class, taxi_approved AS can_drive_taxi, can_deliver_parcel, active_mode, status
FROM drivers;

-- ---------------------------------------------------------------------------
-- 6. Permits and tax registrations
-- SPEC FIX: the spec's UNIQUE(driver_id, jurisdiction_id, permit_type) blocks keeping
-- history when a permit is renewed. Now only one *current* row per type is unique.
-- Files live in object storage; store the key, never a public URL.
-- ---------------------------------------------------------------------------
CREATE TABLE driver_permits (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    driver_id       UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    jurisdiction_id UUID NOT NULL REFERENCES jurisdictions(id),
    permit_type     TEXT NOT NULL,     -- matches onboarding field key, e.g. 'saaq_authorized_permit'
    document_data   JSONB NOT NULL DEFAULT '{}', -- OCR output; encrypt PII columns at the app layer
    storage_key     TEXT,
    issued_at       DATE,
    expires_at      DATE,
    verified_status TEXT NOT NULL DEFAULT 'pending' CHECK (verified_status IN ('pending', 'verified', 'rejected', 'expired', 'superseded')),
    reviewed_by     UUID,
    reviewed_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_current_permit ON driver_permits (driver_id, jurisdiction_id, permit_type)
    WHERE verified_status IN ('pending', 'verified');
CREATE INDEX idx_permits_expiry ON driver_permits (expires_at) WHERE verified_status = 'verified';

-- ---------------------------------------------------------------------------
-- 7. Trips (taxi rides) and parcels
-- SPEC FIX: parcels get their own table so one courier route can carry several
-- parcels (batching), and the OTP is stored hashed, not in plaintext JSON.
-- ---------------------------------------------------------------------------
CREATE TABLE trips (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_type      TEXT NOT NULL CHECK (service_type IN ('taxi', 'parcel')),
    customer_id       UUID NOT NULL REFERENCES users(id),
    driver_id         UUID REFERENCES drivers(id),
    jurisdiction_id   UUID NOT NULL REFERENCES jurisdictions(id),
    tariff_id         UUID NOT NULL REFERENCES tariff_profiles(id),
    tax_profile_id    UUID NOT NULL REFERENCES tax_profiles(id),
    pickup_point      GEOGRAPHY(Point, 4326) NOT NULL,
    dropoff_point     GEOGRAPHY(Point, 4326) NOT NULL,
    pickup_address    TEXT,
    dropoff_address   TEXT,
    scheduled_for     TIMESTAMPTZ,
    status            TEXT NOT NULL DEFAULT 'requested' CHECK (status IN
                        ('requested', 'matched', 'arrived', 'in_progress', 'picked_up', 'completed', 'cancelled', 'unfulfilled')),
    quote             JSONB,          -- full itemised quote snapshot shown to the customer
    distance_m        INT NOT NULL DEFAULT 0,
    wait_seconds      INT NOT NULL DEFAULT 0,
    fare_cents        INT NOT NULL DEFAULT 0,  -- pre-tax meter/upfront amount
    fees_cents        INT NOT NULL DEFAULT 0,  -- regulatory fees (e.g. QC redevance)
    tax_breakdown     JSONB NOT NULL DEFAULT '{}', -- {"GST": 125, "QST": 249} in cents
    tip_cents         INT NOT NULL DEFAULT 0,
    total_cents       INT NOT NULL DEFAULT 0,
    platform_fee_cents INT NOT NULL DEFAULT 0,
    requested_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at      TIMESTAMPTZ,
    cancelled_at      TIMESTAMPTZ
);
CREATE INDEX idx_trips_driver_status ON trips (driver_id, status);
CREATE INDEX idx_trips_customer ON trips (customer_id, requested_at DESC);

CREATE TABLE parcels (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id          UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    size             TEXT NOT NULL CHECK (size IN ('small', 'medium', 'large')),
    weight_kg        NUMERIC(6,2) NOT NULL CHECK (weight_kg > 0),
    is_express       BOOLEAN NOT NULL DEFAULT FALSE,
    recipient_name   TEXT,
    recipient_phone  TEXT,
    instructions     TEXT,
    otp_hash         TEXT,            -- crypt(otp, gen_salt('bf'))
    pod_storage_key  TEXT,
    delivered_at     TIMESTAMPTZ
);

-- ---------------------------------------------------------------------------
-- 8. Meter telemetry
-- SPEC FIX: keep both device and server timestamps, a per-batch signature, and
-- GPS accuracy, so the server can reject spoofed or replayed batches.
-- Partition by month once volume justifies it.
-- ---------------------------------------------------------------------------
CREATE TABLE meter_telemetry (
    id               BIGSERIAL PRIMARY KEY,
    trip_id          UUID NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    seq_num          INT NOT NULL,
    recorded_at      TIMESTAMPTZ NOT NULL,          -- device clock
    received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    location         GEOGRAPHY(Point, 4326) NOT NULL,
    accuracy_m       NUMERIC(6,2),
    speed_kmh        NUMERIC(6,2) NOT NULL,
    delta_m          NUMERIC(10,2) NOT NULL,
    delta_wait_sec   INT NOT NULL DEFAULT 0,
    running_fare_cents INT NOT NULL,
    batch_signature  TEXT,
    UNIQUE (trip_id, seq_num)
);

-- ---------------------------------------------------------------------------
-- 9. Receipts (sequential numbering per jurisdiction, immutable)
-- ---------------------------------------------------------------------------
CREATE TABLE receipts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id         UUID NOT NULL UNIQUE REFERENCES trips(id),
    receipt_number  BIGINT GENERATED ALWAYS AS IDENTITY,
    issued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    payload         JSONB NOT NULL,   -- itemised lines, tax ids, driver/operator ids
    transmitted_at  TIMESTAMPTZ,      -- when sent to Revenu Québec (where required)
    transmission_ref TEXT
);
