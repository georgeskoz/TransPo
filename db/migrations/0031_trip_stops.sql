-- Stops on a taxi ride, between pickup and drop-off, in order: [{lat, lng, address}].
-- The meter runs through them; the estimate is the route through every stop.
-- How many a rider may add is per market: market_settings.pickup_rules.max_stops (default 3, 0 = off).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS stops JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Rider changed the destination during the ride (taxi): one entry per change, oldest first:
-- [{at, from_address, to_address, lat, lng, estimate_cents}]. The meter decides the fare; the
-- estimate is the new route from the pickup through the stops to the new drop-off.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS destination_changes JSONB NOT NULL DEFAULT '[]'::jsonb;
