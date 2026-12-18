-- Taxi: the rider's note for the driver ("door 3", "big suitcase"), shown on the offer and the trip.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS rider_note TEXT;
