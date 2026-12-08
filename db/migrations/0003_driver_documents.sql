-- Driver document photos: files live in a private bucket (driver_permits.storage_key);
-- the API hands out short-lived signed URLs to upload and to view them.

-- A renewal (new pending document) may now sit next to the still-valid verified one, so the
-- driver keeps working while the renewal is reviewed. At most one of each per document type.
DROP INDEX IF EXISTS uq_current_permit;
CREATE UNIQUE INDEX uq_pending_permit ON driver_permits (driver_id, jurisdiction_id, permit_type)
    WHERE verified_status = 'pending';
CREATE UNIQUE INDEX uq_verified_permit ON driver_permits (driver_id, jurisdiction_id, permit_type)
    WHERE verified_status = 'verified';

-- Reason shown to the driver when a document is rejected.
ALTER TABLE driver_permits ADD COLUMN IF NOT EXISTS review_note TEXT;
