-- Taxi ordered for someone else: the passenger's live tracking link (texted to them). Only the
-- SHA-256 of the token is kept, like parcel tracking links; the page works until 48 h after the ride ends.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passenger_tracking_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS trips_passenger_tracking_idx ON trips (passenger_tracking_hash) WHERE passenger_tracking_hash IS NOT NULL;
