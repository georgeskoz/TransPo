# TransPo

Taxi + parcel delivery platform for Gatineau/Quebec and Ottawa/Ontario, built so new cities and
provinces are added through configuration (geofences, tariffs, tax profiles, onboarding forms).

## Layout

```
apps/
  api/            Fastify + TypeScript API (quotes, trips, driver mode, onboarding, admin)
  rider-app/      Expo React Native: Book a ride / Send a package, fr/en
  driver-app/     Expo React Native: availability modes with taxi lock, onboarding forms, meter
  admin-portal/   Next.js: tariffs with fare simulator, permit review queue
packages/
  pricing/        Quote + tax engine (CTQ tax-included meter, redevance, GST/QST/HST, tips, payouts)
  dispatch/       H3 ring search, road-ETA ranking, timed offers, parcel batching
  onboarding/     Onboarding JSON schemas (fr/en) + submission validation
  client/         Typed API client, French/English strings, demo mode
  ui/             Shared React Native components (buttons, cards, segmented control…)
db/
  migrations/     PostgreSQL + PostGIS schema
  seeds/          Dev data: Canada, QC, ON, Gatineau, Ottawa (placeholder polygons)
docs/SPEC-REVIEW.md   What changed from the original spec and what still needs checking
```

## Run it

```bash
pnpm install
docker compose up -d                     # PostGIS + Redis
cp .env.example .env && export $(cat .env | xargs)
pnpm db:seed                             # migrations + dev seed
pnpm test                                # unit tests; API tests run when DATABASE_URL is set
pnpm --filter @transpo/api dev           # http://localhost:3000
```

### Apps

```bash
# Rider and driver apps (Expo). Without EXPO_PUBLIC_API_URL they run in demo mode.
pnpm --filter @transpo/rider-app start          # scan the QR code with Expo Go
EXPO_PUBLIC_API_URL=http://<your-ip>:3000 EXPO_PUBLIC_USER_ID=<user uuid> pnpm --filter @transpo/rider-app start
EXPO_PUBLIC_API_URL=http://<your-ip>:3000 EXPO_PUBLIC_DRIVER_ID=<driver uuid> pnpm --filter @transpo/driver-app start

# Admin portal (needs ADMIN_TOKEN set on the API; type it in the portal's token box)
NEXT_PUBLIC_API_URL=http://localhost:3000 pnpm --filter @transpo/admin-portal dev
```

Screenshots: `docs/screenshots/`. Sign-in is not built yet: the `x-user-id`, `x-driver-id` and
`x-admin-token` headers stand in for it and must be replaced before any public release.

Money is stored and computed in integer cents. All prices are CAD.

### Live dispatch

`GET /v1/live?role=driver&driver_id=…` or `?role=rider&user_id=…` opens a websocket (protocol in
`apps/api/src/live/protocol.ts`). Drivers send `location` and `offer_response`; the server sends
`offer`, `offer_withdrawn`, `trip` and `driver_location`. Trip steps go through
`POST /v1/trips/:id/status` (driver) and `POST /v1/trips/:id/cancel` (rider).

Matching uses `packages/dispatch`: closest drivers by road ETA in expanding H3 rings (no zones),
taxis only on their own licensing side of the river, couriers anywhere, one 15 s offer at a time,
3 rounds before a trip is `unfulfilled`. Live driver state is in memory, so run one API instance
until the Redis store lands.
