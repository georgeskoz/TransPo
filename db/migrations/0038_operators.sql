-- Operators (Mr. Kozah 2026-12-19): the admin adds taxi and delivery companies from the portal
-- (Paramètres > Exploitants > "Ajouter un exploitant"). Each operator is shown under its LEGAL name on
-- rider receipts, driver statements and accounting, with its address and GST/QST numbers.
-- Pro Taxi stays the first operator (taxi and delivery in Quebec, as before).
ALTER TABLE operators ADD COLUMN IF NOT EXISTS address   TEXT;
ALTER TABLE operators ADD COLUMN IF NOT EXISTS logo_url  TEXT;
-- What the operator runs: 'taxi', 'parcel' (deliveries) or both.
ALTER TABLE operators ADD COLUMN IF NOT EXISTS services  TEXT[] NOT NULL DEFAULT '{taxi,parcel}'
    CHECK (services <@ ARRAY['taxi','parcel']::text[] AND cardinality(services) > 0);
ALTER TABLE operators ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- A market can have one taxi operator (operator_code, as before) and one delivery operator.
ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS parcel_operator_code TEXT REFERENCES operators(code);
-- Until now the market's operator also covered deliveries: keep that.
UPDATE market_settings SET parcel_operator_code = operator_code
 WHERE parcel_operator_code IS NULL AND operator_code IS NOT NULL;
