-- Send or receive a package: who the courier meets at the pickup and how to reach them, what kind of
-- place each end is (apartment, office, hotel...), and where the hand-over happens. NULL for parcels
-- booked by older apps.
ALTER TABLE parcels
    -- {"place", "unit", "spot": "curb"|"door", "contact_name", "contact_phone"}
    ADD COLUMN pickup_details JSONB,
    -- {"place", "unit", "spot": "curb"|"door"|"leave"}; the contact is recipient_name / recipient_phone.
    ADD COLUMN dropoff_details JSONB;
