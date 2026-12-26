#!/usr/bin/env python3
"""Builds the service-area boundaries (Ottawa, Gatineau, Les Collines-de-l'Outaouais) from official open data.

Inputs (committed under data/boundaries/source/, see data/boundaries/README.md):
  ottawa-city-boundary.geojson            City of Ottawa, "City Boundary / Limites de la Ville"
  gatineau-decoupage-administratif.geojson Ville de Gatineau, "Découpage administratif" (5 sectors)
  collines-municipalites.geojson          Quebec "Découpages administratifs" 1/20 000, the 6 municipalities
                                          of the MRC des Collines-de-l'Outaouais (La Pêche/Wakefield, Chelsea...)
  quebec-province.geojson                 same dataset, all administrative regions merged (database only)

Outputs (generated, do not edit by hand):
  packages/geo/src/boundaries.ts          rings used by resolveJurisdiction() in the apps
  db/seeds/0001_ottawa_gatineau.sql       the block between the GENERATED BOUNDARIES markers

Rules applied:
  - Gatineau = union of its five sectors (Aylmer, Hull, Gatineau, Masson-Angers, Buckingham).
  - Both are simplified to ~2 m (topology preserved).
  - The two cities draw the mid-river line differently, so their files overlap by slivers of
    water up to ~150 m wide. Ottawa's own boundary wins there (it is the line Ottawa's taxi
    by-law uses), so Gatineau is clipped by Ottawa and the two never overlap.
  - The Collines municipalities are simplified together to ~5 m (shared borders stay shared), then
    clipped by both cities. Thin gaps left between files are covered by RIVER_GAP_TOLERANCE_M.

Usage: pip install 'shapely>=2.1' && python3 scripts/build-boundaries.py
"""
import json
import re
from pathlib import Path

from shapely import coverage_simplify
from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'data' / 'boundaries' / 'source'
TOLERANCE_DEG = 0.00002  # ~2 m at this latitude
DECIMALS = 6


def load(name):
    return [shape(f['geometry']) for f in json.loads((SRC / name).read_text(encoding='utf-8'))['features']]


def polygons(g):
    if isinstance(g, Polygon):
        return [g]
    if isinstance(g, MultiPolygon):
        return list(g.geoms)
    # GeometryCollection from difference(): keep only areas
    return [p for p in getattr(g, 'geoms', []) if isinstance(p, Polygon)]


def clean(g, min_area_m2=500):
    """Drops slivers left by clipping (a few m² of water)."""
    return MultiPolygon([p for p in polygons(g) if p.area * 8.66e9 >= min_area_m2])


def rnd(coords):
    return [[round(x, DECIMALS), round(y, DECIMALS)] for x, y in coords]


def rings(mp):
    """[[outer, *holes], ...] with [lng, lat] pairs."""
    return [[rnd(p.exterior.coords), *[rnd(i.coords) for i in p.interiors]] for p in mp.geoms]


def wkt(mp):
    def ring(r):
        return '(' + ', '.join(f'{x} {y}' for x, y in r) + ')'
    return 'MULTIPOLYGON(' + ', '.join('(' + ', '.join(ring(r) for r in poly) + ')' for poly in rings(mp)) + ')'


ottawa = unary_union(load('ottawa-city-boundary.geojson')).simplify(TOLERANCE_DEG, preserve_topology=True)
ottawa = clean(ottawa)
gatineau = unary_union(load('gatineau-decoupage-administratif.geojson')).simplify(TOLERANCE_DEG, preserve_topology=True)
gatineau = clean(gatineau.difference(ottawa))
assert ottawa.is_valid and gatineau.is_valid
assert gatineau.intersection(ottawa).area < 1e-12, 'cities must not overlap'

# All of Quebec, for the database only: anywhere outside the municipalities above is plain CA-QC
# (Quebec tariff, taxes and market). ~50 m is enough for a provincial border, and the apps ask the API.
quebec = unary_union(load('quebec-province.geojson')).simplify(0.0005, preserve_topology=True)
quebec = clean(unary_union([quebec, gatineau]).difference(ottawa))
assert quebec.is_valid

CODES = {'La Pêche': 'LA-PECHE', 'Chelsea': 'CHELSEA', 'Cantley': 'CANTLEY', 'Val-des-Monts': 'VAL-DES-MONTS',
         'Pontiac': 'PONTIAC', "L'Ange-Gardien": 'LANGE-GARDIEN'}
features = json.loads((SRC / 'collines-municipalites.geojson').read_text(encoding='utf-8'))['features']
names = [f['properties']['MUS_NM_MUN'] for f in features]
assert sorted(names) == sorted(CODES), names
cities = unary_union([ottawa, gatineau])
collines = []
for name, g in zip(names, coverage_simplify([shape(f['geometry']) for f in features], 0.00005)):
    g = clean(g.difference(cities))
    assert g.is_valid, name
    collines.append((f'CA-QC-{CODES[name]}', name, g))
collines.sort(key=lambda m: m[0])

# The shared border (the Ottawa River line), for drawing on the schematic demo map:
# Ottawa's edge where it faces Gatineau (within ~500 m), west to east, simplified to ~40 m.
shared = ottawa.boundary.intersection(gatineau.buffer(0.006))
shared = linemerge(shared) if shared.geom_type == 'MultiLineString' else shared
river = max(getattr(shared, 'geoms', [shared]), key=lambda l: l.length).simplify(0.0004)
river_coords = rnd(river.coords)
if river_coords[0][0] > river_coords[-1][0]:
    river_coords.reverse()

header = '// GENERATED by scripts/build-boundaries.py from data/boundaries/source. Do not edit.\n'
ts = header + (
    '// Sources: City of Ottawa "City Boundary" (Open Government Licence - City of Ottawa) and\n'
    '// Ville de Gatineau "Découpage administratif" and\n'
    '// Gouvernement du Québec "Découpages administratifs" (Données Québec, CC BY 4.0). See data/boundaries/README.md.\n'
    '/** Polygons as [outer, ...holes]; rings are [lng, lat] like GeoJSON. */\n'
    'export type Rings = readonly (readonly (readonly [number, number])[])[];\n'
    f'export const OTTAWA_BOUNDARY: readonly Rings[] = {json.dumps(rings(ottawa), separators=(",", ":"))};\n'
    f'export const GATINEAU_BOUNDARY: readonly Rings[] = {json.dumps(rings(gatineau), separators=(",", ":"))};\n'
    '/** Municipalities of the MRC des Collines-de-l’Outaouais, around Gatineau. */\n'
    'export const COLLINES_BOUNDARIES: readonly { code: string; city: string; polygons: readonly Rings[] }[] = '
    + json.dumps([{'code': c, 'city': n, 'polygons': rings(g)} for c, n, g in collines], separators=(',', ':'), ensure_ascii=False) + ';\n'
    '/** The Ottawa/Gatineau border along the river, west to east, simplified for drawing only. */\n'
    f'export const RIVER_BORDER: readonly (readonly [number, number])[] = {json.dumps(river_coords, separators=(",", ":"))};\n'
)
(ROOT / 'packages' / 'geo' / 'src' / 'boundaries.ts').write_text(ts, encoding='utf-8')

seed_path = ROOT / 'db' / 'seeds' / '0001_ottawa_gatineau.sql'
seed = seed_path.read_text(encoding='utf-8')
def sql(s):
    return "'" + s.replace("'", "''") + "'"


collines_rows = ',\n'.join(f"  ({sql(c)}, {sql(n)}, '{wkt(g)}')" for c, n, g in collines)
block = f"""-- BEGIN GENERATED BOUNDARIES (scripts/build-boundaries.py; do not edit by hand)
-- Official municipal limits: City of Ottawa "City Boundary" and Ville de Gatineau
-- "Découpage administratif" (all five sectors). Quebec is the whole province
-- (Gouvernement du Québec, "Découpages administratifs"); Ontario carries Ottawa's polygon because
-- taxi rates there are set city by city and Ottawa's is the only one on file. Then the municipalities of the MRC des Collines-de-l'Outaouais (Gouvernement du Québec,
-- "Découpages administratifs" 1/20 000), which take Quebec's tariff, taxes and market from
-- CA-QC. Re-running the seed refreshes them all.
WITH poly AS (
  SELECT
    ST_GeomFromText('{wkt(quebec)}', 4326) AS quebec,
    ST_GeomFromText('{wkt(ottawa)}', 4326) AS ottawa
)
INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT * FROM (
  SELECT 'CA-QC', 'province', 'Québec', 'America/Toronto', (SELECT quebec FROM poly), (SELECT id FROM jurisdictions WHERE code = 'CA')
  UNION ALL
  SELECT 'CA-ON', 'province', 'Ontario', 'America/Toronto', (SELECT ottawa FROM poly), (SELECT id FROM jurisdictions WHERE code = 'CA')
) v
ON CONFLICT (code) DO UPDATE SET boundary = EXCLUDED.boundary;

INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT 'CA-QC-GATINEAU', 'municipality', 'Gatineau', 'America/Toronto', ST_GeomFromText('{wkt(gatineau)}', 4326), id FROM jurisdictions WHERE code = 'CA-QC'
ON CONFLICT (code) DO UPDATE SET boundary = EXCLUDED.boundary;
INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT 'CA-ON-OTTAWA', 'municipality', 'Ottawa', 'America/Toronto', boundary, id FROM jurisdictions WHERE code = 'CA-ON'
ON CONFLICT (code) DO UPDATE SET boundary = EXCLUDED.boundary;
INSERT INTO jurisdictions (code, level, name, timezone, boundary, parent_id)
SELECT v.code, 'municipality', v.name, 'America/Toronto', ST_GeomFromText(v.wkt, 4326), qc.id
FROM (VALUES
{collines_rows}
) AS v(code, name, wkt), (SELECT id FROM jurisdictions WHERE code = 'CA-QC') qc
ON CONFLICT (code) DO UPDATE SET boundary = EXCLUDED.boundary;
-- END GENERATED BOUNDARIES"""
new, n = re.subn(r'-- BEGIN GENERATED BOUNDARIES.*?-- END GENERATED BOUNDARIES', lambda _: block, seed, flags=re.S)
if n != 1:
    raise SystemExit('GENERATED BOUNDARIES markers not found in ' + str(seed_path))
seed_path.write_text(new, encoding='utf-8')

count = lambda mp: sum(len(r) for poly in rings(mp) for r in poly)
print(f'quebec: {len(quebec.geoms)} polygon(s), {count(quebec)} points')
print(f'river border: {len(river_coords)} points; ottawa: {len(ottawa.geoms)} polygon(s), {count(ottawa)} points; gatineau: {len(gatineau.geoms)} polygon(s), {count(gatineau)} points')
for c, n, g in collines:
    print(f'{c} ({n}): {len(g.geoms)} polygon(s), {count(g)} points')
