-- Payments (v0.4): rider cards, fare holds and captures, driver payouts, refunds.
-- Stripe holds every card number; we keep only Stripe ids, statuses and amounts in cents.
-- Funds flow: "separate charges and transfers". The rider is charged on the platform
-- account; after capture, the driver's share is transferred to their Stripe connected
-- account (source_transaction = the charge, so a transfer never runs ahead of the money).

-- The trip's operator type decides which per-trip fees applied (e.g. Ottawa PTC fee), so
-- the final price can be recomputed the same way it was quoted.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS operator_type TEXT NOT NULL DEFAULT 'ptc' CHECK (operator_type IN ('taxi', 'ptc'));
-- Conditions used for surcharges (airport pickup...), kept for the final price.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS conditions TEXT[] NOT NULL DEFAULT '{}';
-- The price actually charged when the trip ended (itemised Quote), and its total.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS final_quote JSONB;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS charged_cents INT;

-- One Stripe customer per rider.
CREATE TABLE payment_customers (
    user_id                    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    stripe_customer_id         TEXT NOT NULL UNIQUE,
    default_payment_method_id  TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One Stripe connected account per driver (Express Dashboard, Stripe-hosted onboarding).
CREATE TABLE driver_payout_accounts (
    driver_id          UUID PRIMARY KEY REFERENCES drivers(id) ON DELETE CASCADE,
    stripe_account_id  TEXT NOT NULL UNIQUE,
    details_submitted  BOOLEAN NOT NULL DEFAULT FALSE,
    payouts_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
    transfers_active   BOOLEAN NOT NULL DEFAULT FALSE,
    requirements_due   TEXT[] NOT NULL DEFAULT '{}',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A rider payment for a trip: the fare (held at booking, captured at drop-off) or a later tip.
CREATE TABLE payments (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trip_id                   UUID NOT NULL REFERENCES trips(id),
    kind                      TEXT NOT NULL CHECK (kind IN ('fare', 'tip')),
    stripe_payment_intent_id  TEXT UNIQUE,
    stripe_charge_id          TEXT,
    status                    TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
                                ('pending', 'requires_action', 'authorized', 'captured', 'cancelled', 'failed')),
    authorized_cents          INT NOT NULL DEFAULT 0 CHECK (authorized_cents >= 0),
    captured_cents            INT NOT NULL DEFAULT 0 CHECK (captured_cents >= 0),
    refunded_cents            INT NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
    currency                  TEXT NOT NULL DEFAULT 'cad',
    failure_code              TEXT,
    disputed                  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (trip_id, kind),
    CHECK (captured_cents <= authorized_cents),
    CHECK (refunded_cents <= captured_cents)
);

-- The driver's share of a payment. 'held' = the driver can't receive transfers yet
-- (payout onboarding not finished); released when their account becomes active.
CREATE TABLE driver_transfers (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id          UUID NOT NULL UNIQUE REFERENCES payments(id),
    trip_id             UUID NOT NULL REFERENCES trips(id),
    driver_id           UUID NOT NULL REFERENCES drivers(id),
    amount_cents        INT NOT NULL CHECK (amount_cents >= 0),
    reversed_cents      INT NOT NULL DEFAULT 0 CHECK (reversed_cents >= 0),
    status              TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'sent', 'failed')),
    stripe_transfer_id  TEXT UNIQUE,
    -- What the amount is made of: {"net_cents":..., "tax_cents":..., "tip_cents":...}
    breakdown           JSONB NOT NULL DEFAULT '{}',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at             TIMESTAMPTZ,
    CHECK (reversed_cents <= amount_cents)
);
CREATE INDEX idx_driver_transfers_driver ON driver_transfers (driver_id, status);

CREATE TABLE refunds (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id         UUID NOT NULL REFERENCES payments(id),
    trip_id            UUID NOT NULL REFERENCES trips(id),
    stripe_refund_id   TEXT UNIQUE,
    amount_cents       INT NOT NULL CHECK (amount_cents > 0),
    -- Taken back from the driver's transfer (0 when the platform absorbs the refund).
    reversal_cents     INT NOT NULL DEFAULT 0 CHECK (reversal_cents >= 0),
    reason             TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
    created_by         UUID REFERENCES users(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_refunds_trip ON refunds (trip_id);

-- Webhook events already handled (Stripe retries, and may deliver an event more than once).
CREATE TABLE payment_events (
    stripe_event_id  TEXT PRIMARY KEY,
    type             TEXT NOT NULL,
    received_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The driver's own sales-tax numbers, printed on receipts when the driver is the supplier
-- (riders need them to claim input tax credits).
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS gst_hst_number TEXT;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS qst_number TEXT;
