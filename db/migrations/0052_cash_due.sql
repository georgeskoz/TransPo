-- Cash rides count in the driver's earnings for the driver's real share, and TransPo's part of the
-- cash (its fee and the taxes on it, the regulatory fee...) comes off the driver's next card payouts.
--
-- cash_due_cents: TransPo's part of the fare the driver took in cash. NULL on older cash rides: nothing is taken for them.
-- cash_breakdown: how the driver's share was worked out (same shape as driver_transfers.breakdown).
ALTER TABLE trips
    ADD COLUMN cash_due_cents INT CHECK (cash_due_cents >= 0),
    ADD COLUMN cash_breakdown JSONB;
CREATE INDEX idx_trips_cash_due ON trips (driver_id) WHERE cash_due_cents > 0;

-- cash_offset_cents: the part of this payout kept to settle cash_due_cents. NULL = not decided yet; decided
-- once, just before the transfer is sent, so a retry always sends the same amount.
ALTER TABLE driver_transfers
    ADD COLUMN cash_offset_cents INT CHECK (cash_offset_cents >= 0),
    ADD CONSTRAINT driver_transfers_offset_fits CHECK (reversed_cents + COALESCE(cash_offset_cents, 0) <= amount_cents);

-- A refund takes the driver's part back from what Stripe sent; past that, the cash offset is undone and
-- the driver owes that cash part again.
ALTER TABLE refunds
    ADD COLUMN cash_reopened_cents INT NOT NULL DEFAULT 0 CHECK (cash_reopened_cents >= 0);
