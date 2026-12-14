-- Mr. Kozah 2026-12-14, after PR #66:
--  * Trip chaining has no distance limit: the driver decides whether to take the next ride. A market may
--    still set market_settings.dispatch.chain_radius_m; null = no limit (now the default).
--  * Out-of-city dispatch charge (Quebec rule as Mr. Kozah described it): when a taxi is dispatched to a
--    pickup in another city than the one it starts from, and the ride doesn't end back in that city,
--    dispatch.out_of_city_cents is added to the fare. Empty (null) = no charge, until staff set an amount.
--  * trips.dispatch_charge: the charge applied to a trip when it was matched (code, label, amount, cities).

ALTER TABLE market_settings ALTER COLUMN dispatch
  SET DEFAULT '{"offer_timeout_sec": 20, "chain_enabled": true, "chain_radius_m": null, "out_of_city_cents": null}';
-- Markets still on the 1500 m default from migration 0023 (nobody chose it) lose the limit.
UPDATE market_settings SET dispatch = dispatch || '{"chain_radius_m": null}' WHERE (dispatch->>'chain_radius_m')::int = 1500;
UPDATE market_settings SET dispatch = dispatch || '{"out_of_city_cents": null}' WHERE NOT dispatch ? 'out_of_city_cents';

ALTER TABLE trips ADD COLUMN IF NOT EXISTS dispatch_charge JSONB;
