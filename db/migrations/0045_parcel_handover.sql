-- Parcel handover: the sender confirms what they hand to the courier, and the courier photographs the
-- parcel at the pickup (in front of the sender) and at the drop-off.
ALTER TABLE parcels
    -- What is inside, in the sender's words, given when they confirm the handover.
    ADD COLUMN contents TEXT,
    -- When the sender confirmed the contents and that nothing in the parcel is prohibited, and which wording they saw.
    ADD COLUMN sender_confirmed_at TIMESTAMPTZ,
    ADD COLUMN sender_declaration TEXT,
    -- Photo of the parcel at the pickup. The drop-off photo stays in pod_storage_key.
    ADD COLUMN pickup_photo_key TEXT;
