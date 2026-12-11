-- Express parcels (direct, no other stops) cost a percentage of the pre-tax delivery price,
-- per market, editable in the admin portal (Paramètres). Georges, 2026-12-11: 30 % by default.
ALTER TABLE market_settings ADD COLUMN parcel JSONB NOT NULL DEFAULT '{"express_rate": 0.3}';

ALTER TABLE settings_changes DROP CONSTRAINT IF EXISTS settings_changes_area_check;
ALTER TABLE settings_changes ADD CONSTRAINT settings_changes_area_check
  CHECK (area IN ('market', 'platform_fee', 'brand', 'receipt', 'tax', 'operator', 'tariff', 'driver_tax', 'parcel'));
