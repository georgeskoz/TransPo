-- Reasons to choose from under 5 stars (Mr. Kozah 2026-12-23). Two lists, edited by admins in the portal
-- (Évaluations): what a customer can say about the driver, and what a driver can say about the customer.
-- 0047 is parcel labels (PR #113).
CREATE TABLE IF NOT EXISTS rating_reasons (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Who the reason is about.
    rated       TEXT NOT NULL CHECK (rated IN ('driver', 'customer')),
    label_fr    TEXT NOT NULL CHECK (char_length(label_fr) BETWEEN 1 AND 60),
    label_en    TEXT NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
    position    SMALLINT NOT NULL DEFAULT 0,
    -- A removed reason is kept inactive, so a phone that still shows it can send it.
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rating_reasons_rated ON rating_reasons (rated, position) WHERE active;

INSERT INTO rating_reasons (rated, label_fr, label_en, position)
SELECT v.* FROM (VALUES
    ('driver', 'En retard', 'Late', 0),
    ('driver', 'Conduite', 'Driving', 1),
    ('driver', 'Véhicule pas propre', 'Car not clean', 2),
    ('driver', 'Comportement', 'Behaviour', 3),
    ('driver', 'Trajet', 'Route', 4),
    ('driver', 'Autre', 'Other', 5),
    ('customer', 'M’a fait attendre', 'Made me wait', 0),
    ('customer', 'Comportement', 'Behaviour', 1),
    ('customer', 'A laissé des saletés', 'Left a mess', 2),
    ('customer', 'Mauvaise adresse', 'Wrong address', 3),
    ('customer', 'Problème de paiement', 'Payment problem', 4),
    ('customer', 'Autre', 'Other', 5)) AS v(rated, label_fr, label_en, position)
WHERE NOT EXISTS (SELECT 1 FROM rating_reasons);

-- What was chosen, as worded that day ([{"fr": "...", "en": "..."}]): renaming or removing a reason later
-- doesn't change past ratings.
ALTER TABLE trip_ratings ADD COLUMN IF NOT EXISTS reasons JSONB NOT NULL DEFAULT '[]';
ALTER TABLE rider_ratings ADD COLUMN IF NOT EXISTS reasons JSONB NOT NULL DEFAULT '[]';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection', 'rider_alerts', 'dispatch', 'pickup_rules', 'scheduling', 'rating_reasons'));
