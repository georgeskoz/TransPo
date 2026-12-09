# Maps, address search and jurisdiction

The rider app gets addresses, map tiles and routes through `@transpo/geo`, a small
provider interface (`search`, `resolve`, `reverse`, `route`, `mapImageUrl`). Screens never
call a vendor API directly, so switching vendors is a config change.

| `EXPO_PUBLIC_MAP_PROVIDER` | Key variable | What it uses |
|---|---|---|
| `api` (production) | none in the app; `GOOGLE_MAPS_API_KEY` on the server | The TransPo API's `/v1/geo/*`, which calls Google with a server key |
| `google` | `EXPO_PUBLIC_GOOGLE_MAPS_KEY` | Places API (New) autocomplete + details, Geocoding (reverse), Routes API, Static Maps |
| `mapbox` | `EXPO_PUBLIC_MAPBOX_TOKEN` | Search Box API (suggest/retrieve/reverse), Directions v5, Static Images |
| unset / no key | — | Demo: built-in list of Gatineau/Ottawa places, straight-line route, schematic map |

Both vendors bill autocomplete per *session* (typing + one pick). The provider keeps one
session token per search and renews it once a suggestion is resolved.

### Through the API (production)

With `EXPO_PUBLIC_MAP_PROVIDER=api` the app calls `/v1/geo/search`, `/place/:id`, `/reverse`,
`/route` and `/map` on the TransPo API (`apps/api/src/geo.ts`). The API runs the same Google
provider with a server key restricted to the server's IP, so nothing in the app can be copied
and reused. The endpoints are public (riders pick addresses before signing in) but only answer
for the service area (Ottawa–Gatineau plus a margin) and allow 120 requests per minute per IP
(`GEO_RATE_PER_MINUTE`). The app keeps one autocomplete session per search and passes its token,
so Google still bills per session, not per keystroke. Map images are fetched by the API and
returned with Google's own cache headers. Server settings: `GEO_PROVIDER` (google | mapbox | demo,
default google when `GOOGLE_MAPS_API_KEY` is set) and `GOOGLE_MAPS_API_KEY` / `MAPBOX_TOKEN`.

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

The boundaries are the cities' official limits (City of Ottawa "City Boundary" and
Ville de Gatineau "Découpage administratif"), generated into the seed and into
`packages/geo/src/boundaries.ts` by `scripts/build-boundaries.py`. Sources, licences and the
rule for the unclaimed river strip are in `data/boundaries/README.md`.
