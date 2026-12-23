-- Driver's home address (driver app: Menu > Settings > Edit address). The driver enters it, staff who review
-- documents read it on the driver page, and it is erased with the account.
-- {"line": "...", "unit": "..." | null, "city": "...", "province": "QC", "postal_code": "J8X 1A1"}
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS home_address JSONB;
