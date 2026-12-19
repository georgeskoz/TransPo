-- Promo code batches (Mr. Kozah 2026-12-19): the admin makes many unique random codes at once
-- (for example 500), all with the same discount, and downloads them as a CSV to email one code
-- per person. Each code in a batch is single-use by default (max_uses 1). A batch is turned on or
-- off as a whole. The codes are ordinary promo_codes rows, so every rule of 0036 applies
-- (paid from TransPo's fee, capped at that fee, driver pay unchanged, in-app payments only).
-- Scope stays promo_codes.service_type: 'taxi', 'parcel' (deliveries) or NULL (both).
CREATE TABLE IF NOT EXISTS promo_batches (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    prefix      TEXT CHECK (prefix ~ '^[A-Z0-9]{0,8}$'),
    size        INT NOT NULL CHECK (size > 0),
    created_by  UUID REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES promo_batches(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS promo_codes_batch_idx ON promo_codes (batch_id) WHERE batch_id IS NOT NULL;
