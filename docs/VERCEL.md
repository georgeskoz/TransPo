# Hosting on Vercel: website and admin portal

Three addresses, two hosts:

| Address | What | Host | Code |
|---|---|---|---|
| `https://www.transpo.site` (and `transpo.site`) | Public website, French first, English at `/en` | Vercel project `transpo-website` | `apps/website` |
| `https://admin.transpo.site` | Admin portal (staff), also the public `/legal` and `/delete-account` pages | Vercel project `transpo-admin` | `apps/admin-portal` |
| `https://api.transpo.site` | API, live dispatch websocket, parcel tracking pages | Linux server (LAUNCH.md, "Deploy") | `apps/api` |

One admin only: `admin.transpo.site` is the TransPo admin portal. The old site's "Admin Login"
(`www.transpo.site/auth/admin`, Vercel project `preview-transpo`, built with Lovable on its own
Lovable Cloud database with email + password accounts) is not merged: it manages none of TransPo's
riders, drivers, trips, parcels or payments, which all live in the TransPo API database. It goes
away with the old site when `www.transpo.site` moves to `transpo-website`. No `appadmin`
subdomain is needed.

## What Vercel has today (checked 2026-12-11)

- `transpo.site`: registered elsewhere, DNS managed at that registrar ("Third Party" in Vercel).
- `www.transpo.site` → project `preview-transpo` (old Lovable site, last deployed Apr 15). Keep it as
  a backup; only its domain moves.
- `admin.transpo.site` already reaches Vercel (answers `404 DEPLOYMENT_NOT_FOUND`), so adding it to
  `transpo-admin` needs no DNS change.
- No `transpo-admin` or `transpo-website` project yet.

The API stays on a server, not on Vercel: live dispatch keeps a websocket open to every driver and
Vercel functions cannot hold one. The apps and the admin portal only need its address.

## The API address everyone uses

- Admin portal (Vercel env): `NEXT_PUBLIC_API_URL=https://api.transpo.site`
- Rider and driver apps (EAS environment variables, `preview` and `production`):
  `EXPO_PUBLIC_API_URL=https://api.transpo.site`
- API server (`deploy/.env.production`): `API_DOMAIN=api.transpo.site`,
  `CORS_ORIGIN=https://admin.transpo.site`

`NEXT_PUBLIC_*` and `EXPO_PUBLIC_*` values are baked in at build time: redeploy (or rebuild the
apps) after changing them. None of them is a secret; never put a key in a `NEXT_PUBLIC_` or
`EXPO_PUBLIC_` variable.

## 1. Admin portal: project `transpo-admin`

1. vercel.com → **Add New… → Project** → import `georgeskoz/TransPo` (allow the Vercel GitHub app
   on that repository if asked).
2. **Project name** `transpo-admin`. **Root Directory**: `apps/admin-portal`. Framework: Next.js
   (detected). Leave the build and install commands alone: `apps/admin-portal/vercel.json` sets them.
3. **Environment Variables** (Production and Preview):
   - `NEXT_PUBLIC_API_URL` = `https://api.transpo.site`
   - `NEXT_PUBLIC_SUPPORT_EMAIL` = the support address shown on `/delete-account` (default transpoeze@gmail.com)
   - `ENABLE_EXPERIMENTAL_COREPACK` = `1` (builds with the repo's pnpm 10, as pinned in `package.json`)
4. **Deploy.** The `*.vercel.app` address opens the sign-in page. Sign-in works once the API is up.
5. **Settings → Domains → Add** `admin.transpo.site`.

## 2. Website: project `transpo-website`

1. **Add New… → Project** → import `georgeskoz/TransPo` again.
2. **Project name** `transpo-website`. **Root Directory**: `apps/website`.
3. **Environment Variables** (optional):
   - `NEXT_PUBLIC_CONTACT_EMAIL` = address for taxi companies and riders (shows a "Write to us"
     button and a footer link; default transpoeze@gmail.com)
   - `ENABLE_EXPERIMENTAL_COREPACK` = `1`
4. **Deploy**, then check the `*.vercel.app` address in French and at `/en`.
5. Move the domain from the old site: **Settings → Domains → Add** `www.transpo.site` and
   `transpo.site`. Vercel says they belong to another project and offers to move them: accept.
   The old project keeps running at its own `*.vercel.app` address. To go back, move the two
   domains back to it.

## 3. DNS

Look at where `transpo.site` is managed (Vercel → **Domains** shows "Vercel" as nameservers if the
domain was bought on Vercel or points to `ns1.vercel-dns.com`).

- **Nameservers are Vercel's:** nothing to add for `www` and `admin`, Vercel creates them. Add the
  API record in Vercel → **Domains → transpo.site → DNS Records**: type `A`, name `api`, value = the
  server's IP.
- **Nameservers elsewhere (GoDaddy, Namecheap, Cloudflare…):** add at that registrar
  - `CNAME` `admin` → the value Vercel shows under the domain in `transpo-admin` (e.g. `cname.vercel-dns.com`)
  - `A` `api` → the server's IP
  - leave the existing `www` and apex records as they are (they already point at Vercel).
  On Cloudflare, set these records to **DNS only** (grey cloud) so Vercel and Caddy can issue certificates.

## 4. Order of work

1. Server up and `curl https://api.transpo.site/health/ready` answers (LAUNCH.md, "Deploy").
2. `transpo-admin` deployed with `NEXT_PUBLIC_API_URL`, domain `admin.transpo.site` added.
3. `CORS_ORIGIN=https://admin.transpo.site` on the server, then `$C up -d` to restart the API.
4. Make yourself super admin (`scripts/add-staff.mjs <username> super_admin`, prints a temporary password) and sign in at `https://admin.transpo.site` with username + password.
5. `transpo-website` deployed and the domain moved.
6. EAS: `EXPO_PUBLIC_API_URL=https://api.transpo.site`, then new TestFlight / internal builds.

The App Store and Google Play listings can use `https://admin.transpo.site/legal/privacy-qc` for the
privacy policy and `https://admin.transpo.site/delete-account` for account deletion.
