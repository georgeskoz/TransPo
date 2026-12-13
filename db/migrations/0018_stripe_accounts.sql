-- Two Stripe accounts: one for taxi rides (the main account, STRIPE_SECRET_KEY) and one for parcel
-- deliveries (STRIPE_PARCEL_SECRET_KEY). Without the parcel keys everything stays on the main account.
-- Every row that points at a Stripe object says which account it lives in. Existing rows were made
-- on the main account, hence the default 'taxi'.

-- A rider has a Stripe customer (and saved cards) in each account they pay through.
ALTER TABLE payment_customers ADD COLUMN IF NOT EXISTS stripe_account TEXT NOT NULL DEFAULT 'taxi'
    CHECK (stripe_account IN ('taxi', 'parcel'));
ALTER TABLE payment_customers DROP CONSTRAINT IF EXISTS payment_customers_pkey;
ALTER TABLE payment_customers ADD PRIMARY KEY (user_id, stripe_account);

-- A driver who does both rides and deliveries has a payout (Connect) account on each platform.
ALTER TABLE driver_payout_accounts ADD COLUMN IF NOT EXISTS stripe_account TEXT NOT NULL DEFAULT 'taxi'
    CHECK (stripe_account IN ('taxi', 'parcel'));
ALTER TABLE driver_payout_accounts DROP CONSTRAINT IF EXISTS driver_payout_accounts_pkey;
ALTER TABLE driver_payout_accounts ADD PRIMARY KEY (driver_id, stripe_account);

-- The account a payment was charged on. Refunds and the driver's transfer follow their payment.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stripe_account TEXT NOT NULL DEFAULT 'taxi'
    CHECK (stripe_account IN ('taxi', 'parcel'));
CREATE INDEX IF NOT EXISTS idx_payments_stripe_account ON payments (stripe_account, created_at);
