-- Ratings both ways: the driver (or courier) rates the customer of a finished trip, as the rider already rates
-- the driver in trip_ratings (0017). Once per trip, 1 to 5 stars, optional comment.
-- Averages are shown to the person rated and to staff; a customer's rating is never shown to other customers.
CREATE TABLE IF NOT EXISTS rider_ratings (
    trip_id     UUID PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
    driver_id   UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    rider_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars       SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment     TEXT CHECK (char_length(comment) <= 500),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rider_ratings_rider ON rider_ratings (rider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trip_ratings_rider ON trip_ratings (rider_id, created_at DESC);
