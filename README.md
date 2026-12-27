# TransPo

Taxi + parcel delivery platform for Gatineau/Quebec and Ottawa/Ontario, built so new cities and
provinces are added through configuration (geofences, tariffs, tax profiles, onboarding forms).

Powered and built by **EzeTech Inc.**

## Layout

```
apps/
  api/            Fastify + TypeScript API (quotes, trips, driver mode, onboarding, admin)
  rider-app/      Expo React Native: Book a ride / Send a package, fr/en
  driver-app/     Expo React Native: availability modes with taxi lock, onboarding forms, meter
  admin-portal/   Next.js: tariffs with fare simulator, permit review queue
  website/        Next.js static site for www.transpo.site (FR at /, EN at /en). Hosting: docs/VERCEL.md
packages/
  pricing/        Quote + tax engine (CTQ tax-included meter, redevance, GST/QST/HST, tips, payouts)
  dispatch/       H3 ring search, road-ETA ranking, timed offers, parcel batching
  onboarding/     Onboarding JSON schemas (fr/en) + submission validation
  client/         Typed API client, French/English strings, demo mode
  ui/             Shared React Native components (buttons, cards, segmented control…)
db/
  migrations/     PostgreSQL + PostGIS schema
  seeds/          Dev data: Canada, QC, ON, Gatineau, Ottawa (official city limits, see data/boundaries)
docs/SPEC-REVIEW.md   What changed from the original spec and what still needs checking
docs/PAYMENTS.md      Stripe card payments, driver payouts, receipts, refunds, and the accounts to set up
docs/LAUNCH.md        Pilot launch: accounts and keys, licences, deployment, open gaps
deploy/               Production Docker images (API, admin portal), Caddy HTTPS, settings template
```

## Deploy

See [docs/LAUNCH.md](docs/LAUNCH.md): one server with Docker Compose (`deploy/`), managed PostgreSQL
with PostGIS, a private S3 bucket, and the accounts to create first.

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

# Admin portal: create the first super admin (prints a temporary password), then sign in with username + password
node scripts/add-staff.mjs georges super_admin you@example.com   # email optional; or: --reset-password / --remove georges
NEXT_PUBLIC_API_URL=http://localhost:3000 pnpm --filter @transpo/admin-portal dev
```

Screenshots: `docs/screenshots/`.

### Sign-in

Riders and drivers are passwordless: they get a 6-digit code by SMS (email for recovery). Staff sign
in to the admin portal with a username (or email) and a password that a super admin set (no codes, no "forgot
password"; see `apps/api/src/staff-password.ts`). The API returns a
15-minute access token (JWT, sent as `Authorization: Bearer …`) and a 60-day refresh token that is
replaced on every refresh; reusing an old one ends the session. Each session is for one app
(rider, driver or admin), so a rider token never opens driver or admin endpoints. Admin access
comes only from `staff_members` (see `scripts/add-staff.mjs`); nobody can sign up as staff.
Roles: `super_admin` (manages staff and passwords), `admin`, `finance`, `dispatcher`, `reviewer`
(what each may open: `apps/api/src/staff-access.ts`).

In development the API prints codes in its log, and `AUTH_EXPOSE_CODES=1` also returns them to
the apps. In production (`NODE_ENV=production`) the API refuses to start without `AUTH_SECRET`,
Twilio (SMS) and SendGrid (email) settings; see `.env.example`.

**Sign-up and recovery.** A first sign-in creates the account; the apps then ask for a name, an
email (optional for riders, required and confirmed for drivers) and one tick per legal document
(`packages/client/src/legal.ts`; accepted versions are kept in `user_consents`, and a new version asks
again). There is no password to forget: someone who loses their number signs in with the email they
confirmed (`purpose: "recover"`), then confirms a new number, which signs out every other device.
Without a confirmed email, support verifies them by hand (`EXPO_PUBLIC_SUPPORT_EMAIL` shows the
address). Codes are limited per phone/email to one every 30 s (`AUTH_RESEND_COOLDOWN_S`) and 5 per
15 minutes, and 5 tries each; the API says how long to wait and how many tries are left. A code is
only good for what it was sent for: a sign-in code can't confirm a deletion or an email change.

### Driver documents

Drivers photograph each document the onboarding form for their city asks for (licence, permits,
insurance, checks). The photo goes straight from the phone to a **private** bucket through a
signed URL that works for one file, for 10 minutes; the API never makes a file public. Submitting
the form creates one pending row per document in the admin queue (`/permits`), where a reviewer
opens the photo through a 5-minute signed link, enters the expiry date, and approves or rejects
it with a reason the driver sees. Taxi mode unlocks when the last required document is approved. A new driver account stays
*pending review* (cannot go online) until staff approve it on the portal's Drivers page (`/drivers`),
which needs every document reviewed first; suspending a driver there takes them offline at once.
A renewal sits next to the still-valid approved document until it is approved itself.

Production storage (`STORAGE_DRIVER=s3`, see `.env.example`):
- keep the bucket private with *Block all public access* on, and server-side encryption on by default;
- allow `PUT` and `GET` from the app and portal origins in the bucket's CORS rules (needed for the web builds);
- add a lifecycle rule to delete objects under `drivers/` that were never submitted (for example after 7 days),
  and set retention for submitted documents to match the regulators' record-keeping rules.

### Payments

Riders save a card through Stripe's card sheet. **Taxi rides are paid on the meter**: the rider
sees an estimate (a range), booking holds the estimate plus room for traffic, the driver app's
meter runs from "Start trip" to drop-off, and the API charges the meter after checking it against
the GPS trail (anything above the hold is a second charge to the same card). **Parcels** have an
upfront price, held at booking and charged at delivery. The API then stores a receipt and pays the driver's share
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
3 rounds before a trip is `unfulfilled`. Live state (driver positions, offers, which instance holds
which socket) is in Redis when `REDIS_URL` is set, so several API instances can run behind a load
balancer; without it, it is in memory and there must be exactly one instance
(`apps/api/src/live/hub.ts`, `kv.ts`). `REDIS_URL=redis://localhost:6379 pnpm test` also runs the
two-instance test.

### Live GPS and push notifications

The driver app tracks location with an `expo-location` background task while the driver is online
or carrying a trip (Android shows a "sharing your location" notification; iOS shows the blue
indicator). With the app open, fixes go over the socket; in the background they are posted in
batches to `POST /v1/drivers/me/location` (`{ locations: [...] }`, fixes older than 2 minutes are
ignored). While a trip is on, a trail is kept in `trip_locations` (about one point per 10 s / 20 m)
and served at `GET /v1/trips/:id/path` to the rider and that driver.

Riders see the car move on the trip map, with heading and the path driven so far, and get one
"driver nearby" push when the driver comes within 400 m of the pickup (straight line, GPS fixes
better than 150 m only), then a "driver arrived" push when the driver taps Arrived. The distance is
set per market in the portal (Paramètres, "Avis au client", 100 to 1,500 m;
`market_settings.rider_alerts.nearby_m`, migration 0022).

Push goes through Expo (`apps/api/src/push.ts`). Apps register their token at
`POST /v1/push-tokens` after sign-in; a token belongs to that session, so signing out stops it,
and tokens Expo reports as `DeviceNotRegistered` are switched off.

| Who | When | Android channel |
|---|---|---|
| Driver | Offer while the app is in the background or closed (stays open until it times out; opening the app shows it again) | `offers` (loud) |
| Driver | Rider cancelled a matched trip | `trips` |
| Rider | Driver on the way (with ETA), almost there, arrived, parcel picked up, completed/delivered, no drivers available | `trips` |

French or English follows the account's language. Notifications that arrive while the app is open
stay silent, since the screen already shows the change, except "driver nearby" and "driver arrived",
which still show a banner and play a sound.

To turn it on for real devices:

1. `npx eas-cli@latest init` in each app (writes `extra.eas.projectId` to `app.json`), or set `EXPO_PUBLIC_EAS_PROJECT_ID`.
2. Upload an FCM V1 service-account key (Android) and let EAS create the APNs key (iOS): `npx eas-cli@latest credentials`.
3. Build a development build (`eas build --profile development`): Expo Go has no background location and no remote push on Android.
4. Set `PUSH_PROVIDER=expo` on the API (and `EXPO_ACCESS_TOKEN` if push security is on).

**Android builds**: GitHub > Actions > "Android build" (`apk` to install on a phone, `aab` for Google
Play). Push on Android also needs a Firebase project with the apps `ca.transpo.rider` and
`ca.transpo.driver`: put its `google-services.json` in each EAS project as a file variable named
`GOOGLE_SERVICES_JSON` (production environment, visibility "sensitive"), and do step 2 above.
Without it the apps work but get no push.

