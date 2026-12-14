-- Offer cascade and trip chaining (Mr. Kozah 2026-12-14). Per market, in Paramètres:
--   offer_timeout_sec  how long each driver has to accept before the offer moves to the next closest (20 s)
--   chain_enabled      offer a taxi ride to a driver finishing a ride nearby (passenger still aboard)
--   chain_radius_m     how close that drop-off must be to the new pickup (straight line, 1500 m)

ALTER TABLE market_settings ADD COLUMN IF NOT EXISTS dispatch JSONB NOT NULL
  DEFAULT '{"offer_timeout_sec": 20, "chain_enabled": true, "chain_radius_m": 1500}';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel', 'inspection', 'rider_alerts', 'dispatch'));
