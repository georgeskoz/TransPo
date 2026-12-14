-- Rider "driver nearby" alert (Mr. Kozah 2026-12-13): the rider gets one push when the driver comes
-- within market_settings.rider_alerts.nearby_m metres (straight line) of the pickup, then a second one
-- when the driver taps "Arrived". 400 m by default; staff change it per market in Paramètres.

ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS rider_alerts JSONB NOT NULL DEFAULT '{"nearby_m": 400}';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection', 'rider_alerts'));
