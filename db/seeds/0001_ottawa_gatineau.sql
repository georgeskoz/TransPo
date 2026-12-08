-- Development seed: Canada, Quebec, Ontario, Gatineau, Ottawa.
-- WARNING: the polygons are rough hand-drawn placeholders that split the two cities
-- along the Ottawa River near downtown. Replace with Statistics Canada census
-- subdivision boundaries (CSD 2481017 Gatineau, 3506008 Ottawa) before launch.
-- Idempotent: safe to re-run.

INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
VALUES ('CA', 'country', 'Canada', 'America/Toronto', NULL, NULL)
ON CONFLICT (code) DO NOTHING;

WITH poly AS (
  SELECT
    ST_Multi(ST_GeomFromText('POLYGON((-75.95 45.47, -75.75 45.435, -75.71 45.428, -75.69 45.432, -75.60 45.46, -75.45 45.52, -75.45 45.70, -75.95 45.70, -75.95 45.47))', 4326)) AS gatineau,
    ST_Multi(ST_GeomFromText('POLYGON((-76.35 45.00, -75.25 45.00, -75.25 45.50, -75.45 45.515, -75.60 45.455, -75.69 45.428, -75.71 45.424, -75.75 45.431, -75.95 45.465, -76.35 45.55, -76.35 45.00))', 4326)) AS ottawa
)
INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT * FROM (
  SELECT 'CA-QC', 'province', 'Québec', 'America/Toronto', (SELECT gatineau FROM poly), (SELECT id FROM jurisdictions WHERE code = 'CA')
  UNION ALL
  SELECT 'CA-ON', 'province', 'Ontario', 'America/Toronto', (SELECT ottawa FROM poly), (SELECT id FROM jurisdictions WHERE code = 'CA')
) v
ON CONFLICT (code) DO NOTHING;

INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT 'CA-QC-GATINEAU', 'municipality', 'Gatineau', 'America/Toronto', boundary, id FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT (code) DO NOTHING;
INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT 'CA-ON-OTTAWA', 'municipality', 'Ottawa', 'America/Toronto', boundary, id FROM jurisdictions WHERE code = 'CA-ON'
ON CONFLICT (code) DO NOTHING;

-- Tax profiles (mirror packages/pricing/src/presets.ts)
INSERT INTO tax_profiles (jurisdiction_id, version, rules)
SELECT id, 1, '{"components":[{"code":"GST","rate":0.05},{"code":"QST","rate":0.09975}],
  "fees":[{"code":"QC_REDEVANCE","label":"Redevance – transport rémunéré de personnes","amount_cents":90,"service_types":["taxi"],"taxable":true}]}'
FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT DO NOTHING;
INSERT INTO tax_profiles (jurisdiction_id, version, rules)
SELECT id, 1, '{"components":[{"code":"HST","rate":0.13}],"fees":[]}' FROM jurisdictions WHERE code = 'CA-ON'
ON CONFLICT DO NOTHING;
INSERT INTO tax_profiles (jurisdiction_id, version, rules)
SELECT id, 1, '{"components":[],"fees":[{"code":"OTT_PTC_ACCESSIBILITY","label":"City of Ottawa accessibility fee","amount_cents":10,"service_types":["taxi"],"operator_types":["ptc"],"taxable":false}]}'
FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'
ON CONFLICT DO NOTHING;

-- Tariffs
INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents, taxes_included, version)
SELECT id, 'taxi', 'day', '05:00', '22:59', 410, 205, 77, TRUE, 1 FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT DO NOTHING;
INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents, taxes_included, version)
SELECT id, 'taxi', 'night', '23:00', '04:59', 470, 235, 89, TRUE, 1 FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT DO NOTHING;
INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents, taxes_included, surcharges, version)
SELECT id, 'taxi', 'all_day', '00:00', '23:59', 380, 209, 54, FALSE,
  '[{"code":"YOW_PICKUP","label":"Ottawa Airport pickup fee","amount_cents":556,"applies_when":"airport_pickup","taxable":true,"taxes_included":false}]', 1
FROM jurisdictions WHERE code = 'CA-ON-OTTAWA'
ON CONFLICT DO NOTHING;
INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents, multiplier, version)
SELECT id, 'parcel', p.period, p.ws::time, p.we::time, 450, 145, 35, p.mult, 1
FROM jurisdictions, (VALUES ('day', '05:00', '22:59', 1.0), ('night', '23:00', '04:59', 1.1)) AS p(period, ws, we, mult)
WHERE code = 'CA'
ON CONFLICT DO NOTHING;

-- Backdate seed rows so historical quotes in tests resolve (CTQ rates in force since 2022-09-12).
UPDATE tariff_profiles SET effective_from = '2022-09-12' WHERE version = 1 AND created_by IS NULL AND effective_from > '2022-09-12';
UPDATE tax_profiles    SET effective_from = '2022-09-12' WHERE version = 1 AND created_by IS NULL AND effective_from > '2022-09-12';

-- Parcel tariff v2 (2026-12): size/weight tier surcharges and demand pricing up to 2.0x.
-- Amounts are placeholders to tune from the Admin Portal; they match DEFAULT_PARCEL_SURCHARGES.
INSERT INTO tariff_profiles (jurisdiction_id, service_type, period, window_start, window_end, base_fare_cents, per_km_cents, per_min_wait_cents,
                             multiplier, max_surge_multiplier, surcharges, version, effective_from)
SELECT id, 'parcel', p.period, p.ws::time, p.we::time, 450, 145, 35, p.mult, 2.0,
  '[{"code":"PARCEL_MEDIUM","label":"Medium parcel","amount_cents":300,"applies_when":"parcel_medium","taxable":true},
    {"code":"PARCEL_LARGE","label":"Large parcel","amount_cents":700,"applies_when":"parcel_large","taxable":true},
    {"code":"PARCEL_HEAVY","label":"Heavy parcel (over 30 kg)","amount_cents":1000,"applies_when":"parcel_heavy","taxable":true},
    {"code":"PARCEL_EXPRESS","label":"Express (direct, no other stops)","amount_cents":600,"applies_when":"parcel_express","taxable":true}]',
  2, '2026-12-01'
FROM jurisdictions, (VALUES ('day', '05:00', '22:59', 1.0), ('night', '23:00', '04:59', 1.1)) AS p(period, ws, we, mult)
WHERE code = 'CA'
ON CONFLICT DO NOTHING;
