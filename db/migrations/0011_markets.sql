-- Markets: rider-facing brand, operating company and TransPo's platform fee, per jurisdiction.
-- TransPo is the platform (card payments in the app, the apps, a fee on each paid trip). A market can
-- show riders the licensed taxi company that operates there (Pro Taxi in Gatineau) with
-- "Powered by TransPo" underneath. The most specific jurisdiction with a row wins (city, then
-- province, then country); places without a row get TransPo with PLATFORM_FEE_RATE.
-- The legal choices (receipt supplier, who is paid) are not decided in code: see docs/QUEBEC.md.

CREATE TABLE operators (
    code             TEXT PRIMARY KEY,            -- 'PRO_TAXI'
    legal_name       TEXT NOT NULL,
    display_name     TEXT NOT NULL,
    gst_hst_number   TEXT,
    qst_number       TEXT,
    neq              TEXT,                        -- Quebec enterprise number
    ctq_number       TEXT,                        -- CTQ registration / licence number, printed on receipts when set
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE market_settings (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction_id  UUID NOT NULL REFERENCES jurisdictions(id),
    version          INT NOT NULL DEFAULT 1,
    effective_from   TIMESTAMPTZ NOT NULL DEFAULT '2000-01-01',
    operator_code    TEXT REFERENCES operators(code),
    -- {name, tagline_fr, tagline_en, powered_by, logo_url, color}
    brand            JSONB NOT NULL,
    -- {taxi: {rate, flat_cents}, parcel: {rate, flat_cents}, placeholder}
    platform_fee     JSONB NOT NULL,
    -- {show_operator}: print the operator on rider receipts. The supplier follows the tax remitter.
    receipt          JSONB NOT NULL DEFAULT '{"show_operator":false}',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (jurisdiction_id, version)
);

-- Which market settings (brand, operator, fee rule) each trip was booked under, for receipts and reports.
ALTER TABLE trips ADD COLUMN market_setting_id UUID REFERENCES market_settings(id);
ALTER TABLE trips ADD COLUMN operator_code TEXT REFERENCES operators(code);
CREATE INDEX idx_trips_operator ON trips (operator_code, completed_at);
