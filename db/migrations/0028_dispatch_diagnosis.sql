-- Why a request ended with "No driver available".
--  * unfulfilled_reason: what the rider is told (no_drivers_online, no_drivers_nearby, drivers_busy,
--    no_answer, area_closed).
--  * dispatch_diagnosis: for staff, each online driver the dispatcher looked at and why they got no offer
--    (no GPS for a while, inspection missing, no permit for the pickup, too far, busy, too few seats, offline).
ALTER TABLE trips ADD COLUMN IF NOT EXISTS unfulfilled_reason TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS dispatch_diagnosis JSONB;
