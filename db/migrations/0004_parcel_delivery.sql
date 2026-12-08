-- Package delivery: pickup/drop-off instructions, proof of delivery (PIN or photo),
-- shareable tracking links, and the size tier the parcel was priced at.

ALTER TABLE parcels
    ADD COLUMN pickup_instructions TEXT,
    -- `instructions` (from 0001) holds the drop-off instructions.
    ADD COLUMN tier TEXT CHECK (tier IN ('small', 'medium', 'large')),
    ADD COLUMN is_heavy BOOLEAN NOT NULL DEFAULT FALSE,
    -- What the courier must collect to finish: the recipient's PIN, a photo at the door,
    -- or either one (PIN when someone answers, photo otherwise).
    ADD COLUMN proof_required TEXT NOT NULL DEFAULT 'pin' CHECK (proof_required IN ('pin', 'photo', 'pin_or_photo')),
    ADD COLUMN pod_method TEXT CHECK (pod_method IN ('pin', 'photo')),
    ADD COLUMN picked_up_at TIMESTAMPTZ,
    -- Public tracking link: only a SHA-256 of the token is stored. Rotating it kills old links.
    ADD COLUMN tracking_token_hash TEXT,
    ADD CONSTRAINT chk_pod_photo_key CHECK (pod_method IS DISTINCT FROM 'photo' OR pod_storage_key IS NOT NULL);

CREATE UNIQUE INDEX uq_parcels_tracking_token ON parcels (tracking_token_hash) WHERE tracking_token_hash IS NOT NULL;

-- Demand pricing looks up open parcel requests near a pickup.
CREATE INDEX idx_trips_open_parcels ON trips USING GIST (pickup_point) WHERE status = 'requested' AND service_type = 'parcel';
