# Maps, address search and jurisdiction

The rider app gets addresses, map tiles and routes through `@transpo/geo`, a small
provider interface (`search`, `resolve`, `reverse`, `route`, `mapImageUrl`). Screens never
call a vendor API directly, so switching vendors is a config change.

| `EXPO_PUBLIC_MAP_PROVIDER` | Key variable | What it uses |
|---|---|---|
| `google` | `EXPO_PUBLIC_GOOGLE_MAPS_KEY` | Places API (New) autocomplete + details, Geocoding (reverse), Routes API, Static Maps |
| `mapbox` | `EXPO_PUBLIC_MAPBOX_TOKEN` | Search Box API (suggest/retrieve/reverse), Directions v5, Static Images |
| unset / no key | — | Demo: built-in list of Gatineau/Ottawa places, straight-line route, schematic map |

Both vendors bill autocomplete per *session* (typing + one pick). The provider keeps one
session token per search and renews it once a suggestion is resolved.

Restrict keys before shipping: Google keys to the app bundle ids and the four APIs above;
Mapbox public tokens (`pk.`) to the app's URLs.

## Recommendation

Google for launch: its Places data is the most complete for Gatineau and Ottawa addresses
and businesses in French and English, and autocomplete sessions that end in a Place Details
(Essentials) call cost about USD 5 per 1,000 after 10,000 free a month (checked Dec 2026,
developers.google.com/maps/billing/pricing). Mapbox is the cheaper alternative while its
introductory Search Box pricing lasts (about USD 3 per 1,000 sessions, 500 free; standard
pricing is USD 11.50 per 1,000 after 2,500 free) and is a config switch away.

## Jurisdiction from coordinates

`resolveJurisdiction(lat, lng)` returns the city, side (QC/ON) and the jurisdiction chain
(`CA-QC-GATINEAU > CA-QC > CA`, `CA-ON-OTTAWA > CA-ON > CA`) using the same polygons as
`db/seeds/0001_ottawa_gatineau.sql`. The app uses it to label places, refuse points outside
the service area, show the YOW airport option only for Ontario pickups, and price in demo
mode. The API still resolves the chain with PostGIS for real quotes.

**Known gap:** the seed polygons are rough. Aylmer (a Gatineau sector, Quebec) currently
falls in the Ottawa polygon, and the area just north of Rideau St (e.g. ByWard Market) falls
in the river gap, outside both. Real municipal boundaries (Statistics Canada census
subdivisions for Gatineau 2481017 and Ottawa 3506008) should replace them in the seed and
in `packages/geo/src/jurisdiction.ts` together.
