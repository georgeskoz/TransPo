-- Driver app Preferences and Earnings extras (Mr. Kozah 2026-12-19, Uber driver app as the reference).
--  * drivers.accept_cash: off = the driver doesn't take cash, the app no longer offers "Paid in cash"
--    at drop-off (the rider pays in the app). On by default, as before.
--  * drivers.min_rider_rating: the driver only gets taxi rides and deliveries from customers whose
--    average is at least this (null = everyone). Customers who don't show an average yet ("new",
--    under 3 ratings) are always offered. Staff assigning a trip by hand are not limited by it.
--  * driver_online_sessions: when the driver was online (any working mode), for "hours online" on the
--    Earnings tab. Kept by a trigger on drivers.active_mode, so every path that changes the mode
--    (app, staff, inspection, suspension, account deletion) opens or closes a session.
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS accept_cash BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS min_rider_rating NUMERIC(2,1)
    CHECK (min_rider_rating IS NULL OR (min_rider_rating >= 1 AND min_rider_rating <= 5));

CREATE TABLE IF NOT EXISTS driver_online_sessions (
    id         BIGSERIAL PRIMARY KEY,
    driver_id  UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at   TIMESTAMPTZ,
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS idx_driver_online_sessions ON driver_online_sessions (driver_id, started_at DESC);
-- At most one open session per driver.
CREATE UNIQUE INDEX IF NOT EXISTS uq_driver_online_open ON driver_online_sessions (driver_id) WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION driver_online_session_track() RETURNS trigger AS $$
BEGIN
  IF NEW.active_mode <> 'offline' AND (TG_OP = 'INSERT' OR OLD.active_mode = 'offline') THEN
    INSERT INTO driver_online_sessions (driver_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  ELSIF TG_OP = 'UPDATE' AND NEW.active_mode = 'offline' AND OLD.active_mode <> 'offline' THEN
    UPDATE driver_online_sessions SET ended_at = now() WHERE driver_id = NEW.id AND ended_at IS NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_driver_online_session ON drivers;
CREATE TRIGGER trg_driver_online_session AFTER INSERT OR UPDATE OF active_mode ON drivers
  FOR EACH ROW EXECUTE FUNCTION driver_online_session_track();

-- Drivers online right now start their first session now.
INSERT INTO driver_online_sessions (driver_id)
SELECT id FROM drivers WHERE active_mode <> 'offline' ON CONFLICT DO NOTHING;
