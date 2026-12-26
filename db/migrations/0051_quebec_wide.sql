-- Pickups anywhere in Quebec: the seed now gives CA-QC the whole province instead of Gatineau's
-- polygon. A point inside no municipality on file is then plain CA-QC, except in the thin strips
-- between two municipalities' files (0007), which still go to the nearest one. So the order is:
-- municipality, strip, province, country.

CREATE OR REPLACE FUNCTION resolve_jurisdiction_chain(p_lng DOUBLE PRECISION, p_lat DOUBLE PRECISION)
RETURNS TABLE (id UUID, code TEXT, level TEXT, timezone TEXT, depth INT)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE pt AS (
        SELECT ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326) AS g
    ), inside AS (
        SELECT j.*
        FROM jurisdictions j, pt
        WHERE j.is_active
          AND j.boundary IS NOT NULL
          AND ST_Contains(j.boundary, pt.g)
    ), near AS (
        SELECT j.*, ST_Distance(j.boundary::geography, pt.g::geography) AS dist_m
        FROM jurisdictions j, pt
        WHERE j.is_active
          AND j.level = 'municipality'
          AND j.boundary IS NOT NULL
          AND ST_DWithin(j.boundary::geography, pt.g::geography, 400)
    ), gap AS (
        SELECT n.id, n.parent_id, n.code, n.level, n.timezone
        FROM near n
        WHERE NOT EXISTS (SELECT 1 FROM inside WHERE level = 'municipality')
          AND (SELECT count(*) FROM near) >= 2
        ORDER BY n.dist_m
        LIMIT 1
    ), leaf AS (
        SELECT c.id, c.parent_id, c.code, c.level, c.timezone
        FROM (
            SELECT i.id, i.parent_id, i.code, i.level, i.timezone,
                   CASE i.level WHEN 'municipality' THEN 0 WHEN 'province' THEN 2 ELSE 3 END AS rank
            FROM inside i
            UNION ALL
            SELECT g.id, g.parent_id, g.code, g.level, g.timezone, 1 FROM gap g
        ) c
        ORDER BY c.rank
        LIMIT 1
    ), chain AS (
        SELECT l.id, l.parent_id, l.code, l.level, l.timezone, 0 AS depth FROM leaf l
        UNION ALL
        SELECT p.id, p.parent_id, p.code, p.level, p.timezone, c.depth + 1
        FROM jurisdictions p JOIN chain c ON p.id = c.parent_id
    )
    SELECT chain.id, chain.code, chain.level, chain.timezone, chain.depth FROM chain ORDER BY depth;
$$;
