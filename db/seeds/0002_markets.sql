-- Markets (see migration 0011). Re-running the seed keeps edits made since: rows are only inserted.
--
-- Quebec: riders see "Pro Taxi", with "Propulsé par TransPo / Powered by TransPo" underneath.
-- TransPo's fee, set by Mr. Kozah 2026-12-09: 25 % of the pre-tax taxi fare and 25 % of the pre-tax
-- delivery price, no flat amount. Change it in the portal (Frais plateforme), which adds a new version.
-- Pro Taxi drivers certify a daily vehicle inspection before taxi rides (migration 0021), valid 24 hours.
-- Receipts name Pro Taxi as the operator; the supplier stays the driver (QC_TAX_REMITTER) until the accountant decides.

INSERT INTO operators (code, legal_name, display_name)
VALUES ('PRO_TAXI', 'Pro Taxi', 'Pro Taxi')
ON CONFLICT (code) DO NOTHING;

INSERT INTO market_settings (jurisdiction_id, version, operator_code, parcel_operator_code, brand, platform_fee, receipt, inspection)
SELECT id, 1, 'PRO_TAXI', 'PRO_TAXI',
  '{"name":"Pro Taxi","tagline_fr":"Le taxi de Gatineau","tagline_en":"Gatineau''s taxi","powered_by":true,"logo_url":null,"color":"#F2B705"}',
  '{"taxi":{"rate":0.25,"flat_cents":0},"parcel":{"rate":0.25,"flat_cents":0},"placeholder":false}',
  '{"show_operator":true}',
  '{"required":true,"valid_hours":24}'
FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT (jurisdiction_id, version) DO UPDATE SET platform_fee = EXCLUDED.platform_fee
  -- Databases seeded with the earlier placeholder amounts get the real ones; fees set in the portal stay.
  WHERE (market_settings.platform_fee->>'placeholder')::boolean;
