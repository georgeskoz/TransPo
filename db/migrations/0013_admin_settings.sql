-- Business settings that staff change in the admin portal (Paramètres), with a log of every change.
--
-- Platform fees, brand, receipt options and the GST/QST mode live in market_settings (a new version
-- per change, so trips keep the rule they were booked under). Tariffs get a new tariff_profiles
-- version per change. Operator details are edited in place. Each change writes one settings_changes
-- row: who, when, what it was before and after, and the reason typed in the portal.

CREATE TABLE settings_changes (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    changed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    changed_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    -- Kept as text so the log still reads right after the staff account is deleted.
    changed_by_name  TEXT,
    area             TEXT NOT NULL CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax')),
    -- What was changed: a market code ('CA-QC'), an operator code, 'CA/parcel/day', or a driver id.
    target           TEXT NOT NULL,
    before           JSONB,
    after            JSONB,
    reason           TEXT
);
CREATE INDEX idx_settings_changes_at ON settings_changes (changed_at DESC);
CREATE INDEX idx_settings_changes_target ON settings_changes (target, changed_at DESC);

-- Who remits the GST/QST (or HST) on fares in this market: {"remitter": "driver" | "agent" | "platform"}.
-- No remitter = the environment default (QC_TAX_REMITTER in Quebec, PAYMENTS_TAX_REMITTER elsewhere),
-- which is what the code did before this setting existed.
ALTER TABLE market_settings ADD COLUMN tax JSONB NOT NULL DEFAULT '{}';
ALTER TABLE market_settings ADD COLUMN created_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- Per-driver exception to the market's GST/QST mode (NULL = follow the market).
ALTER TABLE drivers ADD COLUMN tax_remitter TEXT CHECK (tax_remitter IN ('driver', 'agent', 'platform'));

-- The mode a trip was settled under, frozen when its receipt is issued, so the receipt, the driver's
-- transfer and the tax statements always agree even if the setting changes later.
ALTER TABLE trips ADD COLUMN tax_remitter TEXT CHECK (tax_remitter IN ('driver', 'agent', 'platform'));
