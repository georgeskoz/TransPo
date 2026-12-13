-- Daily vehicle inspection (Pro Taxi, Mr. Kozah 2026-12-13): before going online for taxi rides, the driver
-- ticks a checklist for the car on file and certifies it. A certification lets the driver drive taxi for
-- market_settings.inspection.valid_hours (24 by default) from the moment it was signed. A defect report
-- blocks taxi until a new certification without defects; staff see it in the portal.
-- The wording is Mr. Kozah's and has not been reviewed by a lawyer or Pro Taxi (see docs/INSPECTION.md).

-- Per market: whether drivers must certify, and for how long a certification stays valid.
ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS inspection JSONB NOT NULL DEFAULT '{"required": false, "valid_hours": 24}';
UPDATE market_settings SET inspection = '{"required": true, "valid_hours": 24}'
 WHERE jurisdiction_id IN (SELECT id FROM jurisdictions WHERE code = 'CA-QC');

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection'));

-- One row per certification or defect report, exactly as the driver signed it. Never changed afterwards.
CREATE TABLE IF NOT EXISTS vehicle_inspections (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    driver_id         UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    vehicle_id        UUID NOT NULL REFERENCES vehicles(id),
    -- Copied at signing time, so later edits to the profile or the car don't change the record.
    driver_name       TEXT NOT NULL,
    plate             TEXT NOT NULL,
    operator_name     TEXT NOT NULL,
    result            TEXT NOT NULL CHECK (result IN ('passed', 'defects')),
    -- [{"code": "brake_fluid", "status": "ok" | "defect" | "na"}, ...] in certificate order
    items             JSONB NOT NULL,
    defect_note       TEXT CHECK (char_length(defect_note) <= 1000),
    text_version      TEXT NOT NULL,
    locale            TEXT NOT NULL CHECK (locale IN ('fr', 'en')),
    certificate_text  TEXT NOT NULL,
    -- The calendar day in Gatineau (America/Toronto) written in the text.
    inspection_date   DATE NOT NULL,
    certified_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Until when the driver may drive taxi on it (null for a defect report).
    valid_until       TIMESTAMPTZ,
    CHECK ((result = 'passed') = (valid_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_vehicle_inspections_driver ON vehicle_inspections (driver_id, certified_at DESC);
CREATE INDEX IF NOT EXISTS idx_vehicle_inspections_defects ON vehicle_inspections (certified_at DESC) WHERE result = 'defects';

-- Records are kept as signed: no update ever, and no delete until the 6-year retention has passed
-- (the account purge deletes a driver only after that, see docs/ACCOUNT-DELETION.md).
CREATE OR REPLACE FUNCTION vehicle_inspections_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'vehicle inspections cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  -- transpo.purge_inspections: set (SET LOCAL) only by test clean-up.
  IF OLD.certified_at > now() - interval '6 years' AND current_setting('transpo.purge_inspections', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'vehicle inspections are kept 6 years' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_vehicle_inspections_immutable ON vehicle_inspections;
CREATE TRIGGER trg_vehicle_inspections_immutable BEFORE UPDATE OR DELETE ON vehicle_inspections
  FOR EACH ROW EXECUTE FUNCTION vehicle_inspections_immutable();

-- Staff follow-up of a defect report (seen, what was done). Separate, so the signed record stays untouched.
CREATE TABLE IF NOT EXISTS vehicle_inspection_reviews (
    inspection_id  UUID PRIMARY KEY REFERENCES vehicle_inspections(id) ON DELETE CASCADE,
    reviewed_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    note           TEXT CHECK (char_length(note) <= 1000),
    reviewed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The inspection rule for one driver: the market of each place the driver works (home jurisdiction and
-- verified permits; the most specific market wins). Required if any of them requires it.
CREATE OR REPLACE FUNCTION driver_inspection_rule(p_driver UUID)
RETURNS TABLE (required BOOLEAN, valid_hours INT, operator_name TEXT) AS $$
  WITH RECURSIVE starts AS (
    SELECT home_jurisdiction_id AS id FROM drivers WHERE id = p_driver AND home_jurisdiction_id IS NOT NULL
    UNION
    SELECT jurisdiction_id FROM driver_permits WHERE driver_id = p_driver AND verified_status = 'verified'
  ), up AS (
    SELECT s.id AS start, j.id, j.parent_id, 0 AS depth FROM starts s JOIN jurisdictions j ON j.id = s.id
    UNION ALL
    SELECT up.start, j.id, j.parent_id, up.depth + 1 FROM up JOIN jurisdictions j ON j.id = up.parent_id
  ), hits AS (
    SELECT DISTINCT ON (up.start) up.start, COALESCE((m.inspection->>'required')::boolean, false) AS req,
           COALESCE((m.inspection->>'valid_hours')::int, 24) AS hours, COALESCE(o.display_name, m.brand->>'name') AS op
      FROM up
      JOIN LATERAL (SELECT * FROM market_settings ms WHERE ms.jurisdiction_id = up.id AND ms.effective_from <= now()
                     ORDER BY ms.version DESC LIMIT 1) m ON true
      LEFT JOIN operators o ON o.code = m.operator_code
     ORDER BY up.start, up.depth
  )
  SELECT COALESCE(bool_or(req), false),
         COALESCE(min(hours) FILTER (WHERE req), 24),
         COALESCE((array_agg(op ORDER BY req DESC))[1], 'TransPo')
    FROM hits
$$ LANGUAGE sql STABLE;

-- Whether the driver may take taxi rides as far as the inspection goes: not required, or the latest record
-- is a certification without defects, for the car now on file, still within its validity.
CREATE OR REPLACE FUNCTION driver_inspection_ok(p_driver UUID) RETURNS BOOLEAN AS $$
  SELECT NOT (SELECT required FROM driver_inspection_rule(p_driver))
      OR COALESCE((SELECT i.result = 'passed' AND i.valid_until > now() AND i.vehicle_id = d.current_vehicle_id
                     FROM drivers d
                     JOIN LATERAL (SELECT * FROM vehicle_inspections v WHERE v.driver_id = d.id ORDER BY v.certified_at DESC LIMIT 1) i ON true
                    WHERE d.id = p_driver), false)
$$ LANGUAGE sql STABLE;
