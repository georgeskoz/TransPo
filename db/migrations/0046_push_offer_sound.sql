-- Ring tone the driver picked on this device for new-ride offers (a sound file bundled in the app).
-- NULL = the classic ring (offer_ring.wav), also for app versions without the choice.
ALTER TABLE push_tokens ADD COLUMN offer_sound TEXT;
