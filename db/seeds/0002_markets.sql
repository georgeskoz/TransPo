-- Markets (see migration 0011). Re-running the seed keeps edits made since: rows are only inserted.
--
-- Quebec: riders see "Pro Taxi", with "Propulsé par TransPo / Powered by TransPo" underneath.
-- PLACEHOLDER FEES, not agreed with anyone: 10 % of the pre-tax taxi fare, 20 % of the pre-tax
-- delivery price, no flat amount. Change them (new version row) once TransPo and Pro Taxi agree.
-- Receipts name Pro Taxi as the operator; the supplier stays the driver (QC_TAX_REMITTER) until the accountant decides.

INSERT INTO operators (code, legal_name, display_name)
VALUES ('PRO_TAXI', 'Pro Taxi', 'Pro Taxi')
ON CONFLICT (code) DO NOTHING;

INSERT INTO market_settings (jurisdiction_id, version, operator_code, brand, platform_fee, receipt)
SELECT id, 1, 'PRO_TAXI',
  '{"name":"Pro Taxi","tagline_fr":"Le taxi de Gatineau","tagline_en":"Gatineau''s taxi","powered_by":true,"logo_url":null,"color":"#F2B705"}',
  '{"taxi":{"rate":0.10,"flat_cents":0},"parcel":{"rate":0.20,"flat_cents":0},"placeholder":true}',
  '{"show_operator":true}'
FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT (jurisdiction_id, version) DO NOTHING;
