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

### Driver documents

Drivers photograph each document the onboarding form for their city asks for (licence, permits,
insurance, checks). The photo goes straight from the phone to a **private** bucket through a
signed URL that works for one file, for 10 minutes; the API never makes a file public. Submitting
the form creates one pending row per document in the admin queue (`/permits`), where a reviewer
opens the photo through a 5-minute signed link, enters the expiry date, and approves or rejects
it with a reason the driver sees. Taxi mode unlocks when the last required document is approved.
A renewal sits next to the still-valid approved document until it is approved itself.

Production storage (`STORAGE_DRIVER=s3`, see `.env.example`):
- keep the bucket private with *Block all public access* on, and server-side encryption on by default;
- allow `PUT` and `GET` from the app and portal origins in the bucket's CORS rules (needed for the web builds);
- add a lifecycle rule to delete objects under `drivers/` that were never submitted (for example after 7 days),
  and set retention for submitted documents to match the regulators' record-keeping rules.

Money is stored and computed in integer cents. All prices are CAD.
