# TransPo

Taxi + parcel delivery platform for Gatineau/Quebec and Ottawa/Ontario, built so new cities and
provinces are added through configuration (geofences, tariffs, tax profiles, onboarding forms).

## Layout

```
apps/
  api/            Fastify + TypeScript API (quotes, driver mode, onboarding schema so far)
  rider-app/      Expo React Native: book a ride / send a package   (placeholder)
  driver-app/     Expo React Native: onboarding, modes, meter         (placeholder)
  admin-portal/   Next.js: tariffs, taxes, schemas, permit review     (placeholder)
packages/
  pricing/        Quote + tax engine (CTQ tax-included meter, redevance, GST/QST/HST, tips, payouts)
  dispatch/       H3 ring search, road-ETA ranking, timed offers, parcel batching
  onboarding/     Onboarding JSON schemas (fr/en) + submission validation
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

Money is stored and computed in integer cents. All prices are CAD.
