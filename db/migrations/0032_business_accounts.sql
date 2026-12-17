-- Business accounts: an office (hotel, clinic, company) orders taxis for its employees or customers
-- and pays TransPo by monthly invoice instead of a card at booking.
--  * business_accounts: created by an admin in the portal. Optional GST/QST numbers print on the invoice;
--    monthly_limit_cents stops new bookings once the month's rides reach it; require_reference makes the
--    per-trip reference (cost centre, room, PO) mandatory.
--  * business_members: rider-app accounts allowed to book on the company's account.
--  * trips.business_account_id: the ride is billed to the company (payment_method 'invoice': no card hold,
--    no in-app tip; the final meter fare + GST/QST goes on the month's invoice).
--  * trips.invoice_driver_cents: the driver's share of an invoiced ride (fare less TransPo's fee), owed by TransPo.
--  * passenger_name / passenger_phone: who rides, when someone else books (shared with "order for someone else").
CREATE TABLE IF NOT EXISTS business_accounts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    billing_email       TEXT NOT NULL,
    billing_address     TEXT,
    gst_number          TEXT,
    qst_number          TEXT,
    monthly_limit_cents INT CHECK (monthly_limit_cents > 0),
    require_reference   BOOLEAN NOT NULL DEFAULT FALSE,
    active              BOOLEAN NOT NULL DEFAULT TRUE,
    notes               TEXT,
    created_by          UUID REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS business_members (
    business_account_id UUID NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by            UUID REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (business_account_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_business_members_user ON business_members (user_id);

ALTER TABLE trips ADD COLUMN IF NOT EXISTS business_account_id UUID REFERENCES business_accounts(id);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS business_reference TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS invoice_driver_cents INT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passenger_name TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS passenger_phone TEXT;
CREATE INDEX IF NOT EXISTS idx_trips_business ON trips (business_account_id, completed_at) WHERE business_account_id IS NOT NULL;

ALTER TABLE trips DROP CONSTRAINT IF EXISTS trips_payment_method_check;
ALTER TABLE trips ADD CONSTRAINT trips_payment_method_check CHECK (payment_method IN ('card', 'cash', 'invoice'));
