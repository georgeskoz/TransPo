-- Jurisdiction lookup across the Ottawa River.
-- The seed now carries the cities' official limits (scripts/build-boundaries.py). Those
-- files leave thin strips of the river (up to ~400 m across near Petrie Island) that
-- neither city claims, so a point on a bridge or a GPS fix just off a shore would get no
-- jurisdiction. When no boundary contains the point, take the nearest municipality, but
-- only when two or more municipalities are within 400 m (i.e. the point sits between
-- cities, not past the outer edge of the service area). Mirrors resolveJurisdiction() and
-- RIVER_GAP_TOLERANCE_M in packages/geo/src/jurisdiction.ts.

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
        ORDER BY CASE j.level WHEN 'municipality' THEN 0 WHEN 'province' THEN 1 ELSE 2 END
        LIMIT 1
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
        WHERE NOT EXISTS (SELECT 1 FROM inside)
          AND (SELECT count(*) FROM near) >= 2
        ORDER BY n.dist_m
        LIMIT 1
    ), leaf AS (
        SELECT i.id, i.parent_id, i.code, i.level, i.timezone FROM inside i
        UNION ALL
        SELECT g.id, g.parent_id, g.code, g.level, g.timezone FROM gap g
    ), chain AS (
        SELECT l.id, l.parent_id, l.code, l.level, l.timezone, 0 AS depth FROM leaf l
        UNION ALL
        SELECT p.id, p.parent_id, p.code, p.level, p.timezone, c.depth + 1
        FROM jurisdictions p JOIN chain c ON p.id = c.parent_id
    )
    SELECT chain.id, chain.code, chain.level, chain.timezone, chain.depth FROM chain ORDER BY depth;
$$;
