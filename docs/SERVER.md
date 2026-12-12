# API server: api.transpo.site

The admin portal (admin.transpo.site, on Vercel) and the apps talk to one API server. It has to be an
always-on Linux machine, not Vercel: it keeps a websocket open to every driver for live dispatch, and
runs Redis next to it. This page sets it up from a Windows PC with nothing but a browser.

| Piece | Where | Cost (about) |
|---|---|---|
| API + Redis + HTTPS (Caddy) | DigitalOcean droplet, Toronto | 12 USD/month (2 GB) to 24 USD (4 GB) |
| Database (PostgreSQL + PostGIS) | Supabase project in **Canada (Central)**, or DigitalOcean Managed PostgreSQL in Toronto | Supabase Pro 25 USD (free plan: no backups, max 2 projects) / DO 15 USD |
| Driver documents (private files) | DigitalOcean Spaces, Toronto (or AWS S3 Montreal) | 5 USD/month |

The database and files stay in Canada, as the Quebec privacy policy says.

## Free test server on your PC (until launch)

While the apps are still in development, the API can run on a Windows PC with Docker Desktop and be
published at `https://api.transpo.site` through a **Cloudflare Tunnel** (transpo.site's DNS is on
Cloudflare). Free, no open ports, HTTPS by Cloudflare; it works while the PC is on. It runs in
development mode: sign-in codes go to the API log (`... logs -f api`) instead of SMS or email, payments
are off unless a Stripe test key is set, driver documents stay on the PC. Test data only.

1. Supabase project (step 1 below), CA certificate saved as `deploy/certs/db-ca.crt`.
2. Cloudflare > Zero Trust > Networks > Tunnels > Create a tunnel (Cloudflared), name `transpo-pc`.
   Copy the token from the install command. Public hostname: `api` . `transpo.site`, service
   **HTTP** `api:3000`.
3. `copy deploy\.env.test.example deploy\.env.test` and fill it in. If an antivirus inspects HTTPS
   (Norton Safe Web does), export its root certificate from Windows (certmgr, Trusted Root, "Norton
   Web/Mail Shield Root", Base-64) to `deploy\certs\extra-ca.crt`; otherwise create that file empty.
4. Start Docker Desktop, then in the repository folder:
   `docker compose -f deploy/docker-compose.test.yml --env-file deploy/.env.test up -d --build`

Moving to the launch server later only changes where it runs: same database, same code.

## 1. Database

**Supabase**
1. supabase.com > New project. Region **Canada (Central)**. Generate a strong database password and
   keep it in your password manager (never in chat or email).
2. **SQL Editor** > paste all of [`deploy/supabase-lockdown.sql`](../deploy/supabase-lockdown.sql) > Run.
   With step 3 this keeps Supabase's public Data API away from TransPo's tables; only our API reads
   the database.
3. **Project Settings > Data API**: turn the Data API off.
4. **Project Settings > Database > SSL Configuration > Download certificate**. Keep the file.
5. **Connect** (top bar) > **Direct** > **Session pooler** > copy the URI (host like
   `aws-1-ca-central-1.pooler.supabase.com`). Put your password in it and change the end
   to `?sslmode=verify-full&sslrootcert=/certs/db-ca.crt`.

**DigitalOcean instead:** Databases > PostgreSQL 16, Toronto. Download the CA certificate, copy the
connection string, same ending. Under *Trusted sources* allow only the droplet (after step 2).

## 2. Server

1. digitalocean.com > Create > Droplets. Region **Toronto**, image **Ubuntu 24.04**, Basic, Regular,
   2 GB or 4 GB. Authentication: **SSH key** (on Windows, PowerShell: `ssh-keygen -t ed25519`, then
   paste the contents of `C:\Users\<you>\.ssh\id_ed25519.pub`). Hostname `transpo-api`. Create.
2. Copy the droplet's **IPv4 address**.
3. Open it > **Access** > **Launch Droplet Console** (a terminal in your browser), and paste:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/georgeskoz/TransPo/main/deploy/setup-server.sh | sudo bash
   ```

   It installs Docker, opens only ports 22/80/443, adds swap, puts the code in `/opt/transpo`, creates
   the settings file with fresh secrets (`AUTH_SECRET`, `OPS_TOKEN`) and installs the `transpo` command.

## 3. DNS

Where transpo.site's DNS is managed (your registrar), add a record:

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `api` | the droplet's IPv4 | 300 (or Auto) |

Leave `admin` and `www` as they are (Vercel). Check from Windows: `nslookup api.transpo.site` shows the IP.

## 4. Files bucket (driver documents)

DigitalOcean > Spaces Object Storage > Create bucket, region **Toronto (TOR1)**, name
`transpo-driver-documents`, keep **File listing: Restricted**. Then Spaces Keys > create a key limited
to that bucket (read/write/delete). Settings for step 5:

```
S3_BUCKET=transpo-driver-documents
S3_ENDPOINT=https://tor1.digitaloceanspaces.com
S3_REGION=us-east-1
AWS_ACCESS_KEY_ID=<Spaces access key>
AWS_SECRET_ACCESS_KEY=<Spaces secret>
```

(AWS S3 in ca-central-1 also works: [LAUNCH.md](LAUNCH.md) section 4, step 2.)

## 5. Settings

In the Droplet Console:

```bash
transpo cert     # paste the database certificate (open the downloaded file in Notepad, copy all)
transpo edit     # fill in the values; Ctrl+O, Enter to save, Ctrl+X to quit
transpo check    # lists what is still missing
```

Type the secrets straight into the server; never paste them into chat or email.

| Setting | From |
|---|---|
| `ACME_EMAIL` | your email (Let's Encrypt writes there if the HTTPS certificate has a problem) |
| `DATABASE_URL` | step 1 |
| `SENDGRID_API_KEY`, `EMAIL_FROM` | SendGrid, with transpo.site authenticated (sign-in and receipt emails) |
| `TWILIO_*` or `AUTH_TEST_PHONES` | Twilio; for the closed pilot before 10DLC approval, list your test phones instead (code 123456) |
| `GOOGLE_ROUTES_API_KEY`, `GOOGLE_MAPS_API_KEY` | Google Cloud, restricted to the droplet's IP ([LAUNCH.md](LAUNCH.md) section 2) |
| `S3_*`, `AWS_*` | step 4 |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | Stripe, **test mode** keys (`sk_test_…`, `pk_test_…`) |
| `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET` | write `whsec_later` for now (step 7) |

**Just to see it run first** (no real bookings): `ROUTING_PROVIDER=rough` instead of the Google keys.
Everything else is still required; the API names any missing setting in `transpo logs`.

## 6. Start

```bash
transpo start
```

It builds the API (a few minutes the first time), creates the tables and reference data, starts the
API, Redis and HTTPS, and waits for `https://api.transpo.site/health/ready`. Then
https://admin.transpo.site no longer says "Cannot reach the server".

Give yourself portal access (super admin):

```bash
transpo add-staff you@transpo.site
```

## 7. Stripe webhooks

Stripe > Developers > Webhooks > Add destination, URL `https://api.transpo.site/v1/payments/webhook`,
twice: **Your account** and **Connected accounts**, with the events in [PAYMENTS.md](PAYMENTS.md). Put
each signing secret (`whsec_…`) in `transpo edit`, then `transpo restart`.

## Every day

| Command | Does |
|---|---|
| `transpo status` | running? |
| `transpo logs` | live API logs (Ctrl+C to stop); `transpo logs caddy` for HTTPS |
| `transpo update` | gets the latest code from GitHub, updates the database, restarts (avoid while trips are offered) |
| `transpo restart` | after changing settings |
| `transpo backup` | copies the database and checks the copy; nightly cron in [LAUNCH.md](LAUNCH.md) section 6 |

## If something is wrong

- **`transpo start` waits forever**: `transpo logs caddy`. "no such host" or a challenge failure means the
  DNS record isn't there yet (step 3); it retries by itself.
- **`self-signed certificate in certificate chain`**: the database URL doesn't end with
  `sslmode=verify-full&sslrootcert=/certs/db-ca.crt`, or `transpo cert` holds the wrong file.
- **`ENETUNREACH` with a Supabase `db.….supabase.co` address**: that is the direct (IPv6) string; use the
  Session pooler one.
- **API restarts in a loop**: `transpo logs` names the missing setting.
