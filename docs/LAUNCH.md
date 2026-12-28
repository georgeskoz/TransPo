# Pilot launch: Ottawa / Gatineau

How to take TransPo from this repository to a small, closed pilot: what to sign up for, what to
apply for, how to deploy, and what still stands between the code and real riders.

Written 2026-12-09. Prices, forms and lead times change: check each provider's page when you start.

**Contents**
1. [The pilot setup](#1-the-pilot-setup)
2. [Accounts and keys to create](#2-accounts-and-keys-to-create)
3. [Licences, tax and legal](#3-licences-tax-and-legal)
4. [Deploy, step by step](#4-deploy-step-by-step)
5. [Mobile apps: test builds and stores](#5-mobile-apps-test-builds-and-stores)
6. [Running the pilot](#6-running-the-pilot)
7. [Pilot limits and open gaps](#7-pilot-limits-and-open-gaps)

---

## 1. The pilot setup

```
 Rider app ─┐                        ┌─ Managed PostgreSQL 16 + PostGIS (Toronto, daily backups)
 Driver app ┼─ https://api.<domain> ─┤
            │  (Caddy → API + Redis) ├─ S3 bucket, private (AWS ca-central-1, Montréal): driver documents
 Staff ─────┴─ https://admin.<domain>│
                 (Caddy → portal)    └─ Twilio (SMS) · SendGrid (email) · Stripe · Google Routes · Expo push
```

- **One Linux server** (for example a DigitalOcean droplet in Toronto, 2 vCPU / 4 GB) runs four
  containers from `deploy/docker-compose.prod.yml`: the API, Redis (live dispatch state), the admin
  portal, and Caddy, which gets HTTPS certificates by itself.
- **The database is managed**, not a container, so backups, point-in-time restore and upgrades are
  handled for you. DigitalOcean Managed PostgreSQL runs in Toronto (TOR1) and supports PostGIS.
  Any PostgreSQL 16 with PostGIS works (AWS RDS in ca-central-1 is the Montréal alternative).
- **Driver documents** go to a private S3 bucket in Canada (`ca-central-1`).
- Everything stays in Canada. Quebec's Law 25 still asks for a privacy assessment before personal
  information leaves Quebec (Toronto counts), see [section 3](#privacy-and-consumer-law).

Why one server: it is enough for a pilot of a few hundred drivers. Live dispatch state (driver
positions, offers, which API holds which socket) is in the Redis container, so when you need more,
run more API containers on the same server (`$C up -d --scale api=2`) or move to several servers
sharing one managed Redis and the database. Caddy spreads requests and websockets across them.

---

## 2. Accounts and keys to create

Start the slow ones first (marked ⏳). All of these should be in the company's name, with a shared
ops email (for example `ops@<domain>`), not a personal one.

| # | Account | What it is for | Where the result goes | Lead time |
|---|---|---|---|---|
| 1 | **Domain name** | `api.` and `admin.` sub-domains, email sender | `API_DOMAIN`, `ADMIN_DOMAIN`, DNS | Minutes |
| 2 | **DigitalOcean** (or AWS) | Server + managed PostgreSQL in Toronto | `DATABASE_URL` | Minutes |
| 3 | **AWS** | Private S3 bucket for driver documents (ca-central-1), an IAM user limited to that bucket | `S3_*`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Minutes |
| 4 | **Twilio** ⏳ | Sign-in codes by SMS (riders, drivers), parcel recipient texts | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Days to weeks (Canada 10DLC or toll-free verification) |
| 5 | **SendGrid** | Sign-in codes by email (staff) | `SENDGRID_API_KEY`, `EMAIL_FROM` | Hours (DNS) |
| 6 | **Stripe** ⏳ | Card holds, charges, receipts, driver payouts (Connect) | `STRIPE_*`, see [PAYMENTS.md](PAYMENTS.md) | Test mode now; live needs business verification |
| 7 | **Google Cloud** | Maps: address search in the rider app, road routes for prices and dispatch | `GOOGLE_ROUTES_API_KEY`, `GOOGLE_MAPS_API_KEY` (both on the server; no key in the apps) | Minutes |
| 8 | **Expo / EAS** | Builds the iOS and Android apps, sends push notifications | `eas init` writes the project id | Minutes |
| 9 | **Apple Developer Program** ⏳ | iOS builds, TestFlight, App Store, push (APNs key) | EAS credentials | Days to weeks for an organisation (needs a D-U-N-S number) |
| 10 | **Google Play Console** ⏳ | Android builds, internal testing, Play Store | EAS submit | Days (identity checks) |
| 11 | **Firebase** | Android push (FCM v1 service-account key) | Uploaded to EAS | Minutes |
| 12 | **Uptime monitor** (UptimeRobot, Better Stack…) | Alert when the API is down | Watches `/health/ready` and `/health/ops` (section 6) | Minutes |

### Details per account

**Twilio (SMS).** Upgrade from the trial (trial accounts only text verified numbers). In Canada,
Twilio recommends application traffic on a **verified toll-free number** or a short code; carriers
filter unregistered application traffic hard ([Twilio Canada guidelines](https://www.twilio.com/en-us/guidelines/ca/sms)).
Buy a Canadian toll-free number, then submit **toll-free verification**
([how](https://twilio.com/docs/sms/a2p-tollfree-verification-on-the-console)): use case "account
verification / one-time passcodes and trip notifications", sample messages in French and English,
and how users opt in (they type their number to sign in). A short code takes 12–16 weeks, so skip it
for the pilot.
**Chosen 2026-12-09: a local Quebec number (579) instead of toll-free.** Canadian local numbers
sending app traffic need the **Canada 10DLC registration** (Console → the number → Compliance
registration: a compliance profile, then the registration, same use case and samples as above)
([how](https://help.twilio.com/articles/55716116667675)). `TWILIO_FROM` is then that local number. Use an API key instead of the main auth token once things work.

**SendGrid (email).** Authenticate your domain (Settings → Sender Authentication: three CNAME
records), then create an API key with **Mail Send** permission only. `EMAIL_FROM` must use that
domain, for example `no-reply@<domain>`.

**Stripe.** Follow [PAYMENTS.md, "What you need to set up"](PAYMENTS.md#what-you-need-to-set-up-mr-kozah):
Canada / CAD account, Connect (marketplace, Express accounts), webhook to
`https://api.<domain>/v1/payments/webhook`, tax numbers. Keep **test keys** for the closed pilot
until the licences in section 3 are granted; the API refuses live keys without `STRIPE_ALLOW_LIVE=1`.

**Google Cloud (maps).** One project, billing on, two keys:
- *Server key* → `GOOGLE_ROUTES_API_KEY`. Enable **Routes API** only; restrict the key to that API
  and to the server's IP address. The API uses it to price every quote on the real road route and to
  rank drivers by driving time. Without it the API refuses to start in production.
- *Maps key* → `GOOGLE_MAPS_API_KEY` (also on the server). Enable **Places API (New)**,
  **Geocoding API**, **Routes API** and **Maps Static API**; restrict the key to those four APIs and
  to the server's IP address. The rider app's address search, route preview and map go through the
  API (`/v1/geo/*`, [MAPS.md](MAPS.md)), so this key never ships in an app. Still set a **daily
  quota** on each API and a **budget alert**.

**Expo / EAS, Apple, Google Play, Firebase.** See [section 5](#5-mobile-apps-test-builds-and-stores).

---

## 3. Licences, tax and legal

**Model (decided 2026-12-09):** TransPo dispatches **licensed taxis paid on the meter**. The rider
app shows an estimate, the driver starts the meter at pickup, and the rider pays the meter at the
official rate. **Parcels** have an upfront price and may use demand pricing. It is not a
ride-sharing (PTC / répondant) platform, so the licences below are the taxi-dispatch ones.

**Platform and operator (decided 2026-12-09):** TransPo is the **platform**: it takes card payments
through the app, runs and updates the apps, and keeps a fee on each paid trip. **Pro Taxi** (about 20
taxis in Gatineau, holder of the Quebec licences) is the first **operator** on it: Quebec riders see
"Pro Taxi, propulsé par TransPo" in the app, on receipts and in texts; elsewhere the app is TransPo.
The fee is set per market in the portal (**Frais plateforme**): 25 % on Quebec taxi rides and 25 % on
deliveries, taken from the driver's share. The legal questions this raises (who is the CTQ dispatcher, who is the merchant of record on
Stripe, how GST/QST and the fee are invoiced, whether Pro Taxi must be on receipts) are listed in
[QUEBEC.md §7](QUEBEC.md#7-platform-and-operator-transpo-and-pro-taxi) and stay settings until answered.

**Launch area (decided 2026-12-09):** The launch is **Gatineau only**. Ottawa taxis are built but switched off
in production (`TAXI_CLOSED_AREAS=CA-ON-OTTAWA` in `deploy/.env.production`): the apps refuse taxi
pickups in Ottawa with a clear message, the driver app's street meter has no Ottawa tariff and
won't start inside Ottawa (it reads `GET /v1/taxi/closed-areas`), while Gatineau taxis may still drop off in Ottawa and parcels
work on both sides. The Ottawa section below is kept for later; to open Ottawa, get the broker
licence, then empty `TAXI_CLOSED_AREAS` and restart the API. Booked trips across the river (an Ottawa
pickup going home to Gatineau, or the reverse) are a separate switch, `TAXI_RETURN_PICKUP`, off by
default ([QUEBEC.md §6](QUEBEC.md#6-settings), question Q16).

**To confirm with Pro Taxi before launch:** that its CTQ répartiteur registration covers ride
requests received through an app (QUEBEC.md Q10); which certified sales-recording system (SEV) its
drivers already use for Revenu Québec (gap A2); TransPo's fee and how it is invoiced (Q13); Pro Taxi's
legal name, NEQ, CTQ number and logo for the app and receipts; and which company's Stripe and Twilio
accounts collect fares and send texts (Q11: the card statement, receipts and the 10DLC registration
carry that company's legal name; texts say "Pro Taxi" in Quebec).

### Ottawa (City of Ottawa, Vehicle-for-Hire By-law 2016-272): on hold, for later

- **Taxicab broker licence**: needed to dispatch taxis in Ottawa
  ([by-law](https://ottawa.ca/en/vehicle-hire-law-no-2016-272), s.35, s.68, s.84). It requires a
  permanent dispatch office in Ottawa, 24/7 dispatch that also takes phone calls, debit and credit
  cards in every taxi, dispatch records kept 3 years, priority for accessible-taxi requests, and
  insurance of at least **$2M commercial general liability** (City named as additional insured) and
  **$2M non-owned automobile**, with 30 days' notice of cancellation to the City. Fees are in
  Schedule A; ask By-law and Regulatory Services (3-1-1) for the application package.
- **Drivers and cars**: each driver needs an Ottawa taxi driver licence, and each car a taxi plate
  (standard or accessible) with its annual inspection. The Ottawa onboarding form asks for them.
- **The meter** ⚠: Ottawa has allowed tablet "soft meters" since 2019, with discounts allowed and
  no surge ([report](https://globalnews.ca/news/5830109/committee-supports-letting-ottawa-cabs-install-new-meters-that-offer-flexible-pricing)).
  Ask the City to confirm that the TransPo driver app's GPS meter is accepted as the taxi's meter,
  or whether drivers must use the car's approved meter (gap A1).
- **YOW airport**: picking up at the Ottawa airport needs an agreement with the Ottawa Airport
  Authority ([commercial ground transportation](https://www.yow.ca/business/commercial-ground-transportation)).
  Until you have one, don't offer airport pickups.

### Gatineau / Quebec (CTQ, SAAQ, Revenu Québec)

- **Répartiteur registration with the CTQ** (dispatcher): a company that receives ride requests and
  assigns them to authorized drivers must register with the CTQ, verify each driver's SAAQ
  authorization and each vehicle's authorization (and re-check them periodically), report quarterly
  (accessible-vehicle requests to the ministry, technology-based requests to the CTQ) and keep its
  records ([Québec.ca](https://www.quebec.ca/transports/routier-passagers/taxi-transport-remunere/repartiteurs-repondants)).
  Registration fees are on the CTQ site.
- **Drivers and cars**: each driver needs the SAAQ authorization to drive a taxi and an authorized
  vehicle; the Quebec onboarding form already asks for them.
- **Meter pricing**: rides booked by phone or hailed in the street use the CTQ taximeter rates
  (base fare, per km, per minute of waiting, night rate from 23:00)
  ([Québec.ca](https://www.quebec.ca/transports/routier-passagers/taxi-trpa/facturation-tarification)).
  TransPo meters app rides at the same CTQ rates. Ask the CTQ to confirm the app's GPS meter is
  acceptable for app bookings (gap A1).
- **Invoice and mandatory billing (Revenu Québec)**: at the end of each ride the driver must give a
  paper or digital invoice with the fare, the separate redevance, and the GST and QST numbers; taxi
  receipts must also go through Revenu Québec's billing system
  ([Revenu Québec](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/facturation-obligatoire/transport-remunere-de-personnes-facturation-obligatoire/particularites-taxi-facturation-obligatoire/)).
  French-first invoices, credit notes and the 48-hour retry are built, and so are the CTQ registers
  and reports (portal **Québec** page); sending to Revenu Québec needs a certified sales-recording
  system (gap A2, [QUEBEC.md](QUEBEC.md)).
- **Redevance** of $0.90 per ride plus GST/QST (in the seed). Ask your accountant who remits it.

### Company and tax

- Incorporate (federal or provincial) and register in Quebec's enterprise register (**NEQ**) to operate there.
- CRA business number, **GST/HST** account, and **QST** registration with Revenu Québec.
- Ask an accountant to confirm, before live payments: `PAYMENTS_TAX_REMITTER` (driver, the default,
  versus platform), TransPo's platform fee and how it is invoiced and taxed (QUEBEC.md Q11-Q13), who remits the redevance, whether Ottawa meter rates already
  include HST, and how the $5.56 YOW fee is taxed (all listed in [SPEC-REVIEW.md](SPEC-REVIEW.md)).

### Insurance

Talk to a commercial broker before the first real ride: the broker licence's $2M general and
non-owned auto liability in Ottawa, confirmation that each driver's taxi insurance covers app
bookings, general liability and cyber for the platform, and goods-in-transit for parcels.

### Privacy and consumer law

- **Quebec Law 25**: name the person in charge of personal information (publish their title and
  contact on the website), publish a privacy policy, and do a short **privacy impact assessment**
  before personal information is stored outside Quebec (the Toronto database). Location is sensitive:
  the apps already ask for it with explanations.
- **PIPEDA** covers Ontario users: the same privacy policy works.
- **Terms of use** for riders and a **driver agreement** (independent contractor terms, payouts,
  deactivation). A lawyer should write both.
- **CASL**: sign-in codes and trip messages are fine; marketing texts or emails need consent.
- The app stores need a public **privacy policy URL** and a **support URL** or email.

---

## 4. Deploy, step by step

Commands run on your computer unless they say "on the server".

**Shortest path for transpo.site:** [SERVER.md](SERVER.md) does steps 1 to 7 from a browser
(Supabase or DigitalOcean database, one setup script, then the `transpo` command on the server).

**1. Database.** Create a DigitalOcean Managed PostgreSQL 16 cluster in **TOR1**. Under *Trusted
sources*, allow only the server. Create a database `transpo`, copy the connection string, download
the CA certificate into `deploy/certs/db-ca.crt` on the server and end the string with
`?sslmode=verify-full&sslrootcert=/certs/db-ca.crt` (plain `sslmode=require` is refused: the API checks the
certificate against public CAs). Enable the extension once:

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
```

(The first migration also runs this; managed databases sometimes need it from the admin user.)

**2. Document bucket.** In AWS S3 (`ca-central-1`): create `transpo-driver-documents` (or another
name), keep **Block all public access** on, default encryption on. Add the CORS rule (PUT and GET
from your admin origin) and the lifecycle rule from the README's *Driver documents* section.
Create an IAM user whose policy allows `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and
`s3:ListBucket` on that bucket only.

**3. Server.** Create an Ubuntu 24.04 droplet in TOR1 (2 vCPU / 4 GB is enough), add your SSH
key, turn on the cloud firewall with ports 22, 80 and 443 only, and install Docker:

```bash
# on the server
curl -fsSL https://get.docker.com | sh
```

**4. DNS.** Point `api.<domain>` (A record) at the server's IP. The admin portal and the public
website run on Vercel: [VERCEL.md](VERCEL.md) (`admin.<domain>` and `www.<domain>` point at Vercel).
To run the portal on this server instead, also point `admin.<domain>` here, set `ADMIN_DOMAIN` and add
`--profile admin` to every `$C` command below.

**5. Settings.** On the server:

```bash
git clone https://github.com/georgeskoz/TransPo.git && cd TransPo
cp deploy/.env.production.example deploy/.env.production
nano deploy/.env.production      # fill in every value (section 2); AUTH_SECRET: openssl rand -base64 48
chmod 600 deploy/.env.production
```

**6. Build, migrate, start.**

```bash
C="docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production"
$C build                 # API image
$C run --rm migrate      # tables + cities, taxes, tariffs (safe to re-run)
$C up -d                 # API, Redis, HTTPS
curl https://api.<domain>/health/ready    # {"ok":true,"routing":"google"}
```

Before deploying a new version, run the test suite against a scratch database; it includes the
end-to-end pilot smoke tests, which go from driver sign-up to a paid ride through the public API:
`apps/api/test/smoke.test.ts` (an Ottawa ride, refunded) and `apps/api/test/pilot-gatineau.test.ts`
(the launch market with the pilot server's settings: Quebec driver and car, Pro Taxi receipt, simulated
Revenu Québec invoice, CTQ report, Ottawa pickups closed). `DATABASE_URL=postgres://... pnpm --filter @transpo/api test`.

If the API stops right away, `$C logs api` names the missing setting (it refuses to start in
production without sign-in senders, S3, Stripe, Google Routes or `CORS_ORIGIN`).

**7. Staff accounts.** Make yourself the first super admin. The script prints a temporary password
once; sign in at `https://admin.<domain>` with your username and that password, then choose your own.
After that, add everyone else from the portal's Staff page (super admins only). Staff never get
codes and there is no "forgot password": a super admin gives them a new temporary password.

```bash
$C run --rm --entrypoint node api /app/scripts/add-staff.mjs <username> super_admin [you@<domain>]
# a super admin who forgot their own password (from the server only):
$C run --rm --entrypoint node api /app/scripts/add-staff.mjs --reset-password <username>
```

**8. Stripe webhook.** Add the endpoint `https://api.<domain>/v1/payments/webhook` with the events
listed in [PAYMENTS.md](PAYMENTS.md) (two destinations: "Your account" and "Connected accounts"), put their `whsec_…` secrets in `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`, and `$C up -d` again.

**9. Smoke test** (test cards, test phones):
1. Rider app (preview build, section 5): sign in by SMS, search an address in Gatineau and in Ottawa, get a quote.
2. Driver app: sign in, fill in the onboarding form, upload documents.
3. Admin portal: approve the documents in **Permis à vérifier**, then approve the driver in **Chauffeurs**.
   Gatineau drivers also enter their car in the driver app (**Compte › Mon automobile**); verify it in the
   portal's **Québec** page, or taxi mode stays locked ("Votre automobile doit être vérifiée").
4. Driver goes online; rider books with test card `4242 4242 4242 4242`; driver gets the offer
   (also with the app in the background), taps **Start trip** (the meter starts), drives, then
   completes; rider sees the car move; the receipt shows the metered fare and the estimate.
5. Refund it from **Paiements**.

**Updating later:** `git pull && $C build && $C run --rm migrate && $C up -d`. The API restarts in a
few seconds; apps reconnect by themselves, and drivers reappear on the map with their next GPS fix.
Avoid deploying while trips are being offered.

---

## 5. Mobile apps: test builds and stores

Bundle ids are set: rider `ca.transpo.rider`, driver `ca.transpo.driver` (change them now if you
prefer, before the first store upload; they can't change afterwards). Each app has an `eas.json`
with three build profiles: `development`, `preview` (internal testers) and `production` (stores).

In each of `apps/rider-app` and `apps/driver-app`:

```bash
npx eas-cli@latest login
npx eas-cli@latest init                       # creates the Expo project, writes its id to app.json
# Settings per environment (preview and production):
npx eas-cli@latest env:create --environment preview --name EXPO_PUBLIC_API_URL --value https://api.<domain> --visibility plaintext
npx eas-cli@latest env:create --environment preview --name EXPO_PUBLIC_MAP_PROVIDER --value api --visibility plaintext   # rider app: maps through the API
npx eas-cli@latest env:create --environment preview --name EXPO_PUBLIC_MARKET --value CA-QC --visibility plaintext        # rider app: Pro Taxi branding before a pickup is chosen
npx eas-cli@latest credentials                # iOS: let EAS create certificates and the push key; Android: upload the FCM v1 key
npx eas-cli@latest build --profile preview --platform all
```

For Android push, create a Firebase project, add two Android apps with the package names above, and
upload the service-account key (Project settings → Service accounts → Generate new private key) in
`eas credentials` → Android → Push notifications (FCM V1).

**Pilot testers:** preview builds install directly on Android (APK link) and on registered iPhones;
for more iPhone testers use TestFlight (`eas build --profile production` then `eas submit`).

**Store review: allow time for these**
- *Background location (driver app).* Apple asks why; the permission text explains it. Google Play
  needs the **background location declaration** in Play Console with a short video of the feature.
- *iPhone only.* `supportsTablet` is `false` in both `app.json` files: no iPad screenshots or iPad layout to
  maintain (iPads still run the iPhone app). It can be turned on later; Apple doesn't let a released app drop iPad.
- *Account deletion.* Built (see [ACCOUNT-DELETION.md](ACCOUNT-DELETION.md)): in both apps' Account tab,
  plus the public web page `https://<admin domain>/delete-account` that Google Play asks for in the
  Data safety form.
- *Google Play, new personal developer accounts* must run a closed test with at least 12 testers for
  14 days before production; an organisation account avoids this.
- Privacy policy URL, support contact, and data-safety / privacy "nutrition" forms in both stores.

---

## 6. Running the pilot

- **Approving drivers:** a new driver is *en attente* and cannot go online. Review every document in
  **Permis à vérifier**, then approve the driver in **Chauffeurs**. Taxi mode unlocks by itself
  when all taxi documents are approved. **Suspendre** takes a driver offline at once.
- **Monitoring:** two monitors in the uptime service.
  1. `https://api.<domain>/health/ready`: the API and its database answer. Down = page someone.
  2. `https://api.<domain>/health/ops` with header `x-ops-token: <OPS_TOKEN>` (or `?token=` if
     the service can't send headers): answers **503** when something is broken behind a healthy
     API: ride requests unmatched for 15 minutes (dispatch stopped), migrations not applied,
     Quebec sales transactions waiting more than 24 hours (Revenu Québec allows 48), a background
     job that stopped, 50+ server errors in 15 minutes, a slow database. Lesser problems (failed
     payments, driver transfers refused, rides open for 6 hours) are warnings: they show in the
     body and on the portal's home page (**État du système**) but keep the answer 200.
  Logs: `$C logs -f api`.
- **Backups:** managed PostgreSQL keeps daily backups with point-in-time restore; check the
  retention in the database settings. On top of that, a nightly cron job on the server keeps a
  second copy outside the database provider and proves it restores:
  ```
  15 3 * * * cd /opt/transpo && docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production --profile tools run --rm backup >> /var/log/transpo-backup.log 2>&1
  ```
  It dumps the database to `/var/backups/transpo` (14 days kept), restores the dump into a
  throwaway PostGIS container, compares every table's row count and the migrations with the live
  database, and exits non-zero if they differ (`scripts/backup-check.sh`). Set `OPS_WEBHOOK_URL`
  to get the result posted (Slack webhook, or the uptime service's "heartbeat" URL so a missed
  night alerts too). Copy `/var/backups/transpo` off the server (e.g. the S3 bucket) if the
  server's disk is the only other place it lives. Do one restore by hand before launch.
- **Costs to watch:** Google Maps usage (quotas), Twilio SMS, Stripe fees. Set budget alerts in each.
- **Secrets:** only in `deploy/.env.production` on the server (never committed). Rotate
  `AUTH_SECRET` only if it leaks: everyone has to sign in again.

---

## 7. Pilot limits and open gaps

### Done

- **Taxis are paid on the meter** (decided 2026-12-09). The rider app shows the estimate as one price
  and the card hold; the driver app runs the meter from "Start trip" (GPS, also in the background,
  priced with the trip's own tariff) and sends it at drop-off; the API checks it against its GPS
  trail and charges it, with a second charge if it runs above the hold. Parcels keep upfront prices.
  Details: [PAYMENTS.md](PAYMENTS.md#checking-the-meter).
- **Prices came from a straight line.** Quotes were priced on straight-line distance × 1.3, and
  drivers were ranked by straight-line time. The API now uses Google's Routes API (traffic-aware
  driving distance and time) for both, refuses to start in production without it, answers
  `503 routing_unavailable` instead of guessing a price when Google fails, and falls back to
  straight-line ranking only for dispatch so an outage slows matching instead of stopping it.
- **No driver could ever go online.** New drivers start as *pending review* and nothing in the API
  or portal could approve them. Staff can now approve (once every document has been reviewed) or
  suspend drivers in the portal's new **Chauffeurs** page.
- **CORS** allowed every website by default; production now needs the admin origin(s) listed.
- **Deploys** cut connections abruptly; the API now shuts down cleanly on restart. A readiness
  check (`/health/ready`) includes the database.
- **Deployment files**: API and portal Docker images (both built and started in production mode
  here), Caddy HTTPS, production settings template, app bundle ids and EAS build profiles.

### A. Need your decision or an outside answer before real riders

| # | Gap | Why it matters | My recommendation |
|---|---|---|---|
| A1 | **Is the phone's GPS meter the legal meter?** The app meters every taxi ride, but regulators may require the car's approved taximeter. | If the City or the CTQ says no, the fare must come from the car's meter. | Ask both (section 3). If needed, I add a step where the driver enters the reading of the car's meter at drop-off, checked against the GPS trail the same way. |
| A2 | **Quebec: one piece left.** Registers, CTQ reports, French-first invoices, GST/QST handling and drivers' statements are built ([QUEBEC.md](QUEBEC.md)). Sending invoices to Revenu Québec (MEV-WEB) needs a sales-recording system Revenu Québec certifies. | Production keeps Gatineau rides closed until then (`QC_PILOT_WITHOUT_BILLING=1` for a closed test-card pilot). | Ask Revenu Québec (partners) whether TransPo should be certified or use a certified commercial system; the open questions are in QUEBEC.md §5. Ask Pro Taxi which certified system its drivers already use: connecting to it may be quicker than certifying TransPo. Ottawa is on hold, so a paid launch waits for this; a closed Gatineau pilot with test cards can run now. |
| A3 | ~~Parcel delivery prices~~ **Done in PR 8 (merged):** $4.50 minimum (first km), $1.00 per additional km, plus demand pricing up to 2x. See [DELIVERY.md](DELIVERY.md). | None. | None. |
| A4 | ~~No in-app account deletion.~~ **Done**: in both apps and on the web, keeping trip and payment records anonymised for 6 years after the tax year (CRA, Revenu Québec). | | See [ACCOUNT-DELETION.md](ACCOUNT-DELETION.md). Ask the accountant/lawyer to confirm no rule needs longer. |
| A5 | **Tax and fee settings unconfirmed** (who remits tax and the redevance, how TransPo's 25 % platform fee is invoiced and taxed, Ottawa HST, YOW fee). | Wrong receipts and wrong payouts. | One meeting with an accountant; the settings are already there. |
| A7 | **TransPo and Pro Taxi roles** (CTQ dispatcher, merchant of record on Stripe, supplier on receipts, fee invoicing, agreement). Branding and the fee are built as settings. | Who registers with whom, whose Stripe account takes the money, what receipts say. | Pro Taxi + accountant + lawyer, questions Q10-Q15 in [QUEBEC.md §7](QUEBEC.md#7-platform-and-operator-transpo-and-pro-taxi). |
| A6 | **Privacy policy, terms, driver agreement, insurance.** | Store listings, licences and the first ride all need them. | Lawyer + insurance broker (section 3). |

### B. Technical limits that are acceptable for a small pilot

Status on 2026-12-09. "PR" = open pull request on GitHub; it closes the gap once merged.

| # | Limit | Status |
|---|---|---|
| B1 | **One API instance.** Driver positions and offers lived in the API's memory. | **Fixed in PR #15.** Live state, offers and dispatch locks are in Redis (`REDIS_URL`); several API instances share them and a restart no longer loses who is online. Without `REDIS_URL` it still runs in memory (one instance). |
| B2 | **Rider-facing ETAs** were straight-line estimates. | **Fixed in PR #16** (stacked on #15, merge after it). Road ETAs from the routing provider, refreshed every minute or when the driver leaves the expected route. |
| B3 | **The Google key shipped in the rider app.** | **Fixed in PR #21.** Address search, route preview and map images go through the API (`/v1/geo/*`, service area only, rate-limited per IP); the key stays on the server, IP-restricted. Set `EXPO_PUBLIC_MAP_PROVIDER=api` and `GOOGLE_MAPS_API_KEY`. |
| B4 | **No error tracking** (Sentry or similar); only server logs. | **Open, needs an account.** Crashes in the apps are invisible. Small: add Sentry (free tier) before the pilot if you create an account. Server-side problems are now covered by `/health/ops` (PR #20). |
| B5 | **No cancellation or no-show fees**, no emailed receipts, no card form in the web rider app. | **Cancellation and no-show fees: not needed** (decided 2026-12-09: taxis in Ottawa and Gatineau don't charge them, so riders cancel for free by design). **Still open:** emailed receipts (needs SendGrid) and a card form in the web rider app; receipts are in the app meanwhile. After the pilot. |
| B6 | **No support tools** in the portal beyond refunds by trip id. | **Fixed in PR #18.** Portal **Trajets** (search by trip id, phone, email, name, date, status; trip timeline, payments, meter check, refund link) and **Personnes** (rider or driver lookup with their trips). |
| B7 | **Meter edge cases**: no switch to the night rate mid-ride; the rider saw the estimate, not the running meter. | **Fixed in PR #19.** The meter splits distance and waiting by tariff period and blends the rates (server checks it the same way); the rider sees the running meter. |
| B8 | **Monitoring and backups** were an uptime check on `/health/ready` and the provider's backups only. | **Fixed in PR #20.** `/health/ops` (503 when dispatch stalls, migrations are missing, Quebec sales wait past 24 h, a background job stops, errors spike), the same report on the portal home page, and a nightly backup that is restored and compared with the live database (section 6). |
| B9 | **No end-to-end test** of the whole pilot flow. | **Fixed in PR #17.** `apps/api/test/smoke.test.ts`: driver sign-up and approval, payouts, rider card, quote, booking, offer, meter ride, charge, receipt, payout and refund, through the public API only. |

Merge order: #15 then #16; the others are independent of each other (small overlaps in
`apps/api/src/app.ts` and `packages/client/src/index.ts` that git may ask to resolve by keeping
both sides).
