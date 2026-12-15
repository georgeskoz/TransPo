-- Driver ID (fleet number), also painted on the taxi's roof light: 00, 01, ... 99, then 100 and up.
-- Stored as a number and shown with at least two digits (7 -> "07"). Unique among drivers not deleted.
--  * New drivers get the lowest free number at sign-up (trigger below).
--  * Staff can set a driver's number on the portal's driver page, e.g. the dome number of a driver already in the
--    fleet; a number someone else holds is refused.
--  * Existing drivers are numbered from 00 in sign-up order.

ALTER TABLE drivers ADD COLUMN IF NOT EXISTS fleet_number INT CHECK (fleet_number >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_fleet_number ON drivers (fleet_number) WHERE deleted_at IS NULL;

-- The lowest number no active driver holds.
CREATE OR REPLACE FUNCTION next_fleet_number() RETURNS INT LANGUAGE sql AS $$
  SELECT min(n)::int FROM generate_series(0, (SELECT count(*) FROM drivers WHERE deleted_at IS NULL)::int) n
   WHERE NOT EXISTS (SELECT 1 FROM drivers d WHERE d.fleet_number = n AND d.deleted_at IS NULL)
$$;

CREATE OR REPLACE FUNCTION drivers_assign_fleet_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.fleet_number IS NULL THEN
    -- One sign-up at a time picks a number, so two new drivers never get the same one.
    PERFORM pg_advisory_xact_lock(hashtext('drivers.fleet_number'));
    NEW.fleet_number := next_fleet_number();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_drivers_fleet_number ON drivers;
CREATE TRIGGER trg_drivers_fleet_number BEFORE INSERT ON drivers FOR EACH ROW EXECUTE FUNCTION drivers_assign_fleet_number();

-- Number existing drivers in sign-up order, after any numbers already set.
WITH todo AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) - 1 AS rn FROM drivers WHERE fleet_number IS NULL AND deleted_at IS NULL
), base AS (SELECT coalesce(max(fleet_number) + 1, 0) AS start FROM drivers WHERE deleted_at IS NULL)
UPDATE drivers d SET fleet_number = base.start + todo.rn FROM todo, base WHERE d.id = todo.id;
