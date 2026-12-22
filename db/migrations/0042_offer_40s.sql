-- Offers ring for 40 s per driver instead of 20 s (Mr. Kozah 2026-12-21). Still set per market in
-- Paramètres (10-60 s): markets where staff chose another time keep it.
ALTER TABLE market_settings ALTER COLUMN dispatch
  SET DEFAULT '{"offer_timeout_sec": 40, "chain_enabled": true, "chain_radius_m": null, "out_of_city_cents": null}';
UPDATE market_settings SET dispatch = dispatch || '{"offer_timeout_sec": 40}' WHERE (dispatch->>'offer_timeout_sec')::int = 20;
