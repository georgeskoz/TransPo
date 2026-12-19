-- Promo codes: made by admins in the portal, typed by riders at booking.
--  * The discount comes off what the rider pays at the end of a ride paid in the app (card). It is
--    never more than TransPo's fee on that ride (25 % in Quebec), nor the amount charged.
--  * TransPo pays the discount out of its fee: the driver's pay never changes (Mr. Kozah 2026-12-18).
--  * Cash and company-account rides don't use the code (it stays available).
CREATE TABLE IF NOT EXISTS promo_codes (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,20}$'),
    description         TEXT,
    kind                TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
    value               INT NOT NULL CHECK (value > 0 AND (kind <> 'percent' OR value <= 100)),
    max_discount_cents  INT CHECK (max_discount_cents > 0),
    service_type        TEXT CHECK (service_type IN ('taxi', 'parcel')),
    starts_at           TIMESTAMPTZ,
    ends_at             TIMESTAMPTZ,
    max_uses            INT CHECK (max_uses > 0),
    per_rider_limit     INT NOT NULL DEFAULT 1 CHECK (per_rider_limit > 0),
    active              BOOLEAN NOT NULL DEFAULT TRUE,
    created_by          UUID REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE trips ADD COLUMN IF NOT EXISTS promo_code_id UUID REFERENCES promo_codes(id);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS promo_discount_cents INT;
CREATE INDEX IF NOT EXISTS trips_promo_idx ON trips (promo_code_id) WHERE promo_code_id IS NOT NULL;
