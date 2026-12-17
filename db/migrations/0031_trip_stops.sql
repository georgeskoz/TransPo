-- Stops on a taxi ride, between pickup and drop-off, in order: [{lat, lng, address}].
-- The meter runs through them; the estimate is the route through every stop.
-- How many a rider may add is per market: market_settings.pickup_rules.max_stops (default 3, 0 = off).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS stops JSONB NOT NULL DEFAULT '[]'::jsonb;
