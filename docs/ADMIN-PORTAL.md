# Admin portal (admin.transpo.site)

Next.js app in `apps/admin-portal`. Staff sign in with a username (or their email) and a password
that a super admin gave them. No codes and no "forgot password": only a super admin sets or resets a staff
password (Staff page), and the person must choose their own at the next sign-in (`/password`).
Five wrong passwords lock the account for 15 minutes (or until a super admin resets it); 20 failed
tries from one address in 15 minutes block that address. Passwords are hashed with scrypt.
The first super admin is made on the server: `node scripts/add-staff.mjs <username> super_admin [email]`.

| Role | Sees and does |
| --- | --- |
| Super admin | Everything, and the only role that manages staff and passwords |
| Admin | Everything except staff |
| Finance (Comptabilité) | Dashboard, accounting, trips, riders, drivers, payments, payouts, fees, Quebec reports; refunds and payout retries. No driver documents, dispatch or settings |
| Dispatcher (Répartition) | Dashboard, live map, trips, riders, drivers; assign, re-dispatch, cancel trips. No money reports, driver documents or settings |
| Reviewer (Vérification) | Reads everything, reviews driver documents and cars |

The API enforces this (`apps/api/src/staff-access.ts`); the portal hides the other pages (`src/app/access.ts`).
French by default, English with the FR | EN switch (kept per browser).

## Demo mode

The portal can run with **no API server**, on sample data kept in the browser: Pro Taxi in
Gatineau, TransPo in Ottawa, 14 drivers, 18 riders, about three weeks of rides and parcels
ending today. Sign in with **any username** and **any password**. A yellow DÉMO / DEMO badge
is on every page. Changes (approve a driver, edit a fee, refund) last until the page is reloaded.

| When | Demo mode |
| --- | --- |
| `NEXT_PUBLIC_DEMO_MODE=1` | on |
| Vercel **preview** deployment without `NEXT_PUBLIC_API_URL` | on |
| Vercel **production** deployment | **always off**, whatever the variables say |
| Anything else | off (talks to `NEXT_PUBLIC_API_URL`) |

The sample data and the pretend server are in `src/demo/` and are only downloaded in demo mode.
Run it locally: `NEXT_PUBLIC_DEMO_MODE=1 pnpm --filter @transpo/admin-portal dev`.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | API base URL, e.g. `https://api.transpo.site`. Required in production. |
| `NEXT_PUBLIC_DEMO_MODE` | `1` = demo mode (ignored on Vercel production). |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | Shown on the public account deletion page (default transpoeze@gmail.com). |
| `NEXT_PUBLIC_MAP_TILES` | Map tiles for the live map, `{z}/{x}/{y}` URL. Default = OpenStreetMap's public tiles, which allow light use only: for a dispatch screen open all day, use a paid tile provider (MapTiler, Stadia, Mapbox raster tiles). |
| `NEXT_PUBLIC_MAP_TILES_CREDIT` | Attribution shown on the map for those tiles. |

## Pages

| Group | Page | What staff do there |
| --- | --- | --- |
| Operations | Dashboard `/` | Today's trips and money, trips running now, work waiting (drivers, documents, disputes), system status |
| | Live map `/live` | Drivers online (free, on a trip, no signal for 2 min) and open trips on a map, refreshed every 5 s; click to see pickup and drop-off, open the trip or the driver |
| | Trips `/trips` | Search by id, phone, name or address; filters; trip detail with meter check and GPS trail; **manual dispatch** before pickup: give the trip to a chosen online driver (same rules as automatic dispatch: working mode, free, pickup-side taxi licence), search again without the current driver, or cancel for the rider (reason required, card hold released); every action logged with who and why |
| | Deliveries `/trips?s=parcel` | Same, parcels only |
| | Riders `/people` | Find a person, open their trips; disable / enable sign-in, delete the account (requests outside the app) |
| Drivers | Drivers `/drivers` | Approve or suspend, GST/QST mode per driver; waiting count in the side bar |
| | Driver page `/driver?id=` | Documents with expiry warnings, car, trips and money over 30 days, payouts waiting; approve, suspend, disable, delete |
| | Documents `/permits` | Review each document photo, expiry date, approve or refuse with a reason |
| Money | Accounting `/accounting` | Comptabilité, for finance staff, admins and super admins. Filters: dates, market, service. **Summary** per day or month (sales, refunds, fares, redevance, GST/QST/HST, tips, TransPo fee and the tax on it, refunds TransPo absorbed, driver earnings, paid / still owed, TransPo net revenue); **GST/QST** what TransPo remits (tax on the redevance, on its own fee, on fares in agent mode) and what drivers remit; **Drivers** earnings per driver and a printable statement each (tax numbers, fare tax, tax paid on TransPo fees for their input tax credits, Quick Method amounts); **Ledger** every charge, refund, payout and reversal, plus a double-entry journal CSV for the accounting software; **Stripe reconciliation** every TransPo record against Stripe's balance transactions (differences, missing items, Stripe fees, bank payouts, disputes). CSV export on every tab. API: `GET /v1/admin/accounting/{summary,tax,drivers,drivers/:id/statement,ledger,journal,stripe}?from=&to=&market=&driver=&service=&format=csv` (`apps/api/src/accounting.ts`; reports in `packages/pricing/src/accounting.ts`) |
| | Payments `/payments` | Latest payments and open disputes, payment / payout / receipt of a trip, refunds, retry payouts |
| | Payouts `/payouts` | Per week: what each driver earned from in-app payments (tips, tax, TransPo fee) and where it is: sent, held (payout setup not finished) or failed; failed transfers with retry; CSV export (also `GET /v1/admin/reports/payouts?from=&to=&format=csv`) |
| | Platform fees `/fees` | TransPo fee per market, what it brought in per period |
| Compliance | Quebec `/quebec` | Mandatory billing (Revenu Québec), cars to register, CTQ / SAAQ / Revenu Québec reports (view, CSV) |
| Setup | Tariffs `/tariffs` | Meter and parcel tariffs with a price simulator |
| | Settings `/settings` | GST/QST mode, fees, express surcharge, brand, operator, tariffs, new markets, change history |
| | Staff `/staff` | Who can open the portal: add (name, username, optional email, role, temporary password shown once), change role, new temporary password, remove. Super admins only; others can look |
| | My password `/password` | Change your own password (forced after a temporary one) |
| Public | `/legal`, `/delete-account` | Legal documents and account deletion without the app |

## Gaps (December 2026 audit)

Still missing for a comfortable launch with Pro Taxi; each needs API work as well:

1. ~~Live board / map~~: done (PR 3, `GET /v1/admin/live` reads the Redis live state, page `/live`).
   It only shows; dispatch stays automatic (see 4).
2. ~~Driver profile page~~, ~~staff management~~, ~~disable / delete accounts~~: done (PR 2).
3. ~~Payouts report~~: done (PR 4, `GET /v1/admin/reports/payouts`, page `/payouts`).
4. ~~Dispatch help~~: done (PR 5, `apps/api/src/admin-dispatch.ts`, migration 0015 `trip_staff_actions`). Staff phone the driver or rider themselves; numbers are on the trip.
