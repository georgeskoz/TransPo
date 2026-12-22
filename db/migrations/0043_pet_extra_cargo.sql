-- Taxi booking options "Pet" and "Extra cargo" (Mr. Kozah 2026-12-22). No price change: the meter decides.
--  * trips.has_pet / trips.extra_cargo: what the rider ticked; shown on the driver's offer and trip.
--  * drivers.accept_pets / drivers.accept_extra_cargo: driver Preferences, on by default. Off = dispatch
--    doesn't offer those rides. Staff assigning a trip by hand are not limited by them.
-- Service animals are not "pets": riders are told not to tick the option for them, drivers that they always ride.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS has_pet BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS extra_cargo BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS accept_pets BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS accept_extra_cargo BOOLEAN NOT NULL DEFAULT true;
