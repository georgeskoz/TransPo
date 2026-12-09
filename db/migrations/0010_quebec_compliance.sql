-- Quebec compliance (v0.8): what the CTQ, the SAAQ and Revenu Québec need from a répondant.
--  * Registers of vehicles and drivers (Regulation T-11.2, r. 4, ss. 26-28, 30).
--  * Trip data for the trip register (s. 29) and the quarterly trip report to the CTQ (s. 35).
--  * Revenu Québec mandatory billing: one sales-recording transaction per invoice, sent to MEV-WEB.
--  * Driver shifts (each SEV user logs in at the start of a shift and out at the end).

-- ---------------------------------------------------------------------------
-- Vehicles (s. 26). A vehicle is registered once its conditions were checked by staff.
-- ---------------------------------------------------------------------------
CREATE TABLE vehicles (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_name                  TEXT NOT NULL,
    owner_contact               TEXT,
    -- "Identifier of the automobile's owner" for the CTQ report (s. 35 (10)(c)): NEQ or SAAQ client number.
    owner_identifier            TEXT,
    -- Record number on the registration certificate (s. 26 (2)).
    registration_record_number  TEXT,
    plate                       TEXT NOT NULL,
    vin                         TEXT NOT NULL CHECK (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
    make                        TEXT NOT NULL,
    model                       TEXT NOT NULL,
    model_year                  INT NOT NULL CHECK (model_year BETWEEN 1990 AND 2100),
    odometer_km_at_registration INT CHECK (odometer_km_at_registration >= 0),
    category                    TEXT NOT NULL DEFAULT 'sedan' CHECK (category IN ('sedan', 'adapted', 'accessible', 'limousine')),
    has_taximeter               BOOLEAN NOT NULL DEFAULT FALSE,
    has_domelight               BOOLEAN NOT NULL DEFAULT FALSE,
    -- Low-emission within the meaning of s. 157 of the Act; otherwise the engine type.
    engine_type                 TEXT NOT NULL CHECK (engine_type IN ('electric', 'plug_in_hybrid', 'hybrid', 'gasoline', 'diesel', 'other')),
    low_emission                BOOLEAN NOT NULL DEFAULT FALSE,
    -- s. 26 (9): staff checked the conditions of s. 20 of the Act (SAAQ authorization, inspection...).
    conditions_verified_at      TIMESTAMPTZ,
    verified_by                 UUID REFERENCES users(id),
    registered_at               TIMESTAMPTZ,
    struck_off_at               TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_vehicles_vin_active ON vehicles (vin) WHERE struck_off_at IS NULL;

-- Drivers register (s. 27).
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS licence_file_number TEXT;       -- "numéro de dossier" on the licence
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS conditions_verified_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS struck_off_at TIMESTAMPTZ;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS current_vehicle_id UUID REFERENCES vehicles(id);

-- Trip facts the reports need: when the ride started, in which vehicle, and the transport mode.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS vehicle_id UUID REFERENCES vehicles(id);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS transport_mode TEXT NOT NULL DEFAULT 'exclusive'
    CHECK (transport_mode IN ('exclusive', 'adapted', 'shared'));
CREATE INDEX IF NOT EXISTS idx_trips_completed ON trips (completed_at) WHERE status = 'completed';

-- ---------------------------------------------------------------------------
-- Revenu Québec mandatory billing (facturation obligatoire).
-- One row per document (invoice or credit note) produced for a Quebec passenger trip. The API
-- acts as the sales-recording system in "server" mode: it numbers the transaction, sends it to
-- MEV-WEB and prints MEV-WEB's answer (transaction number, time, QR code) on the invoice.
-- If MEV-WEB can't be reached the invoice says "PROBLÈME DE COMMUNICATION" and the transaction
-- must still reach Revenu Québec within 48 hours (retried in the background).
-- ---------------------------------------------------------------------------
CREATE TABLE qc_sales_transactions (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sev_number         BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,   -- our transaction number
    trip_id            UUID NOT NULL REFERENCES trips(id),
    kind               TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
    refund_id          UUID REFERENCES refunds(id),
    driver_id          UUID REFERENCES drivers(id),
    device_id          TEXT NOT NULL,
    pricing_type       TEXT NOT NULL,
    subtotal_cents     INT NOT NULL,   -- before tax, redevance included
    gst_cents          INT NOT NULL,
    qst_cents          INT NOT NULL,
    total_cents        INT NOT NULL,
    tip_cents          INT NOT NULL DEFAULT 0,
    payload            JSONB NOT NULL, -- what was (or will be) sent
    status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'transmitted', 'failed')),
    simulated          BOOLEAN NOT NULL DEFAULT FALSE,   -- recorded by the development recorder, never sent
    attempts           INT NOT NULL DEFAULT 0,
    last_error         TEXT,
    rq_transaction_id  TEXT,
    rq_processed_at    TIMESTAMPTZ,
    qr_url             TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    transmit_by        TIMESTAMPTZ NOT NULL DEFAULT now() + interval '48 hours',
    UNIQUE (trip_id, kind, refund_id)
);
CREATE UNIQUE INDEX uq_qc_invoice_per_trip ON qc_sales_transactions (trip_id) WHERE kind = 'invoice';
CREATE INDEX idx_qc_sales_pending ON qc_sales_transactions (created_at) WHERE status <> 'transmitted';

-- Driver shifts: going online starts one, going offline ends it.
CREATE TABLE driver_shifts (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    driver_id   UUID NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_open_shift ON driver_shifts (driver_id) WHERE ended_at IS NULL;
