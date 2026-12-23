-- Several parcels per courier run: each delivery has a short code the customer writes on every box,
-- and the number of boxes, so the courier never mixes up two customers' boxes.
ALTER TABLE parcels
    ADD COLUMN boxes SMALLINT NOT NULL DEFAULT 1 CHECK (boxes BETWEEN 1 AND 10),
    -- e.g. 'K7P4'; the boxes read 'K7P4 1/3', 'K7P4 2/3'... NULL for parcels booked before this.
    ADD COLUMN label_code TEXT;
