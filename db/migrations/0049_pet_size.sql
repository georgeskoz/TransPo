-- What pet comes along (Mr. Kozah 2026-12-23: "maybe large dog not acceptable but small one ok"). No price change.
--  * trips.pet_size: asked when the rider ticks "Pet". NULL with has_pet = an older app that didn't ask:
--    offered to every driver who accepts pets, and shown as "size not given".
--  * trips.pet_note: the rider's own words ("cat in a carrier"), optional.
--  * drivers.max_pet_size: largest pet the driver takes when accept_pets is on. Default: any size.
-- Service animals are still not "pets" and always ride (see 0043).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS pet_size TEXT CHECK (pet_size IN ('small', 'medium', 'large'));
ALTER TABLE trips ADD COLUMN IF NOT EXISTS pet_note TEXT;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS max_pet_size TEXT NOT NULL DEFAULT 'large' CHECK (max_pet_size IN ('small', 'medium', 'large'));
