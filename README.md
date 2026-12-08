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
docs/PAYMENTS.md      Stripe card payments, driver payouts, receipts, refunds, and the accounts to set up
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
pnpm --filter @transpo/rider-app start          # demo mode: sign in with any number and code 123456
EXPO_PUBLIC_API_URL=http://<your-ip>:3000 pnpm --filter @transpo/rider-app start
EXPO_PUBLIC_API_URL=http://<your-ip>:3000 pnpm --filter @transpo/driver-app start

# Admin portal: give someone staff access first, then they sign in with a code sent by email
node scripts/add-staff.mjs you@example.com            # or: --remove you@example.com, or add "reviewer"
NEXT_PUBLIC_API_URL=http://localhost:3000 pnpm --filter @transpo/admin-portal dev
```

Screenshots: `docs/screenshots/`.

### Sign-in

Passwordless. Riders and drivers get a 6-digit code by SMS, staff by email. The API returns a
15-minute access token (JWT, sent as `Authorization: Bearer …`) and a 60-day refresh token that is
replaced on every refresh; reusing an old one ends the session. Each session is for one app
(rider, driver or admin), so a rider token never opens driver or admin endpoints. Admin access
comes only from `staff_members` (see `scripts/add-staff.mjs`); nobody can sign up as staff.

In development the API prints codes in its log, and `AUTH_EXPOSE_CODES=1` also returns them to
the apps. In production (`NODE_ENV=production`) the API refuses to start without `AUTH_SECRET`,
Twilio (SMS) and SendGrid (email) settings; see `.env.example`.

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

### Payments

Riders save a card through Stripe's card sheet, and booking holds the upfront price on it. At
drop-off the API charges the final price: for taxis, never more than the upfront price, and the
meter instead when the meter came in lower. It then stores a receipt and pays the driver's share
to their Stripe Connect account. Holds are released on cancellation, and staff can refund from
the admin portal. Without Stripe keys payments are off; `PAYMENTS_PROVIDER=fake` runs the whole flow
locally without a Stripe account. Setup, settings and the Stripe account checklist:
[docs/PAYMENTS.md](docs/PAYMENTS.md).

Money is stored and computed in integer cents. All prices are CAD.

### Live dispatch

`GET /v1/live` opens a websocket for the signed-in rider or driver (protocol in
`apps/api/src/live/protocol.ts`). Browsers can't set headers on a websocket, so the access token is
sent as the subprotocol `bearer.<token>` next to `transpo.v1`. Drivers send `location` and `offer_response`; the server sends
`offer`, `offer_withdrawn`, `trip` and `driver_location`. Trip steps go through
`POST /v1/trips/:id/status` (driver) and `POST /v1/trips/:id/cancel` (rider).

Matching uses `packages/dispatch`: closest drivers by road ETA in expanding H3 rings (no zones),
taxis only on their own licensing side of the river, couriers anywhere, one 15 s offer at a time,
3 rounds before a trip is `unfulfilled`. Live driver state is in memory, so run one API instance
until the Redis store lands.
