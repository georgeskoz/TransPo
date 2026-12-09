-- Account deletion (v0.8). Required by the App Store (guideline 5.1.1(v)) and Google Play.
--
-- Deleting an account removes the person's identity and personal data at once. Trip, payment and
-- receipt rows stay, linked only to the now-anonymous user id, because tax law requires them:
-- CRA (Income Tax Act s.230, Excise Tax Act s.286) and Revenu Québec (Tax Administration Act s.35)
-- both require records for 6 years from the end of the tax year they relate to. They are purged
-- after that (see docs/ACCOUNT-DELETION.md and apps/api/src/account-deletion.ts purgeExpiredAccounts).

ALTER TABLE users   ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- One row per deleted account. Holds no personal data: just the anonymous ids and dates, so we can
-- prove when a deletion happened and know when the kept records may be purged.
-- No foreign keys: the user and driver rows themselves are removed at purge time.
CREATE TABLE account_deletions (
    user_id        UUID PRIMARY KEY,
    driver_id      UUID,
    requested_via  TEXT NOT NULL CHECK (requested_via IN ('rider_app', 'driver_app', 'web', 'staff')),
    -- Staff member who processed it, when requested_via = 'staff'.
    processed_by   UUID,
    deleted_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Kept trip and payment records are purged on this date (Jan 1, seven years after the deletion year,
    -- i.e. 6 full tax years after the last possible transaction on the account).
    retain_until   DATE NOT NULL,
    purged_at      TIMESTAMPTZ,
    -- Clean-up at outside services (Stripe customer, document files) that failed and must be retried.
    pending_external JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX account_deletions_due_idx ON account_deletions (retain_until) WHERE purged_at IS NULL;

-- A delivery photo is erased when the rider deletes their account; the parcel still records that a
-- photo was the proof (pod_method = 'photo'), and when it was erased.
ALTER TABLE parcels ADD COLUMN IF NOT EXISTS pod_erased_at TIMESTAMPTZ;
ALTER TABLE parcels DROP CONSTRAINT IF EXISTS chk_pod_photo_key;
ALTER TABLE parcels ADD CONSTRAINT chk_pod_photo_key
    CHECK (pod_method IS DISTINCT FROM 'photo' OR pod_storage_key IS NOT NULL OR pod_erased_at IS NOT NULL);
