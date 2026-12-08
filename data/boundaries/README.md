# Service-area boundaries (Ottawa / Gatineau)

The apps and the API decide which city a point is in (taxes, which taxi licence may pick up,
onboarding rules) from these files. They replace the hand-drawn placeholders that put Aylmer
in Ottawa and left the ByWard Market outside both cities.

| File | Publisher | Dataset | Licence | Retrieved |
|---|---|---|---|---|
| `source/ottawa-city-boundary.geojson` | City of Ottawa | Planning map service, layer 165 "City Boundary / Limites de la Ville" (maps.ottawa.ca/arcgis/rest/services/Planning/MapServer/165) | Open Government Licence – City of Ottawa | 2026-12-08 |
| `source/gatineau-decoupage-administratif.geojson` | Ville de Gatineau | "Découpage administratif" on Données Québec (dataset vgat_296280560), the five former cities: Aylmer, Hull, Gatineau, Masson-Angers, Buckingham (MUNID 81017) | CC BY 4.0 | 2026-12-08 |

Statistics Canada's 2021 census subdivision files (CSD 3506008 Ottawa, 2481017 Gatineau)
were the first choice, but their download site and map service were unreachable when this
was built (Cloudflare challenge and 504 time-outs). They describe the same municipal limits;
swap them in later by replacing the two source files and re-running the script.

## Rebuilding

```
pip install shapely
python3 scripts/build-boundaries.py
pnpm db:seed   # refreshes the boundaries in an existing database
```

The script writes `packages/geo/src/boundaries.ts` and the generated block of
`db/seeds/0001_ottawa_gatineau.sql`. It:

- merges Gatineau's five sectors into one polygon;
- simplifies both cities to about 2 m;
- clips Gatineau by Ottawa where the two files overlap in the river (slivers of water up to
  ~150 m wide), so Ottawa's own line, the one its taxi by-law uses, decides those spots.

## The river strip

The two files also leave strips of the Ottawa River that neither city claims (up to ~400 m
across near Petrie Island, tens of metres elsewhere). A point there (a bridge, GPS drift
off a shore) goes to the nearer city when both are within 400 m:
`RIVER_GAP_TOLERANCE_M` in `packages/geo/src/jurisdiction.ts` and
`resolve_jurisdiction_chain()` in `db/migrations/0004_river_gap.sql`. Points past the
outer edge of the service area (Chelsea, Pontiac, Almonte...) still resolve to nothing.
