-- Staff can correct a driver's profile and car from the portal's driver page, before or after approval
-- (admins and super admins only). Each change is kept in the driver's history (driver_events).
--  * vehicles.colour: the car's colour, so riders and staff can spot it (free text, e.g. "Grey").
--  * driver_events.kind gains 'profile_updated' and 'vehicle_updated' ({"changes": {field: {"from", "to"}}}).

ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS colour TEXT;

ALTER TABLE driver_events DROP CONSTRAINT IF EXISTS driver_events_kind_check;
ALTER TABLE driver_events ADD CONSTRAINT driver_events_kind_check CHECK (kind IN (
    'status', 'account_disabled', 'account_enabled', 'document_verified', 'document_rejected',
    'vehicle_verified', 'vehicle_struck_off', 'tax_remitter', 'note', 'profile_updated', 'vehicle_updated'));
