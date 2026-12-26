# Account deletion

Riders and drivers can delete their account from the **Account** tab of either app, or on the public
web page **`/delete-account`** of the admin portal (for people who no longer have the app). Staff can
delete an account for someone who asks by email. Deletion is immediate.

This meets:

- **App Store** guideline 5.1.1(v): apps that let people create an account must let them start its
  deletion inside the app, and the deletion must remove the account, not just deactivate it.
- **Google Play** account deletion policy: deletion inside the app **and** a web link where people
  can ask for deletion without reinstalling. Put `https://<admin domain>/delete-account` in Play
  Console > App content > Data safety > "Delete account URL".
- **Quebec Law 25** and **PIPEDA**: destroy or anonymise personal information once its purpose is
  over, except what another law requires us to keep.

## The flow

1. **Account > Supprimer mon compte / Delete my account.** The app says what is erased and what is
   kept, and lists anything that blocks deletion right now (`GET /v1/me/deletion`).
2. **Send a confirmation code.** A fresh 6-digit code goes to the account's own phone (or email for
   staff-created accounts) (`POST /v1/me/deletion/code`). A stolen, unlocked phone with an open session
   is not enough on its own: a code that went to another number is refused.
3. **Delete permanently** (`POST /v1/me/delete` with the code). The app signs out. Signing in again
   with the same number creates a brand-new, empty account.

Screenshots: `docs/screenshots/rider-delete-account.png`, `docs/screenshots/web-delete-account-blocked.png`.

## What blocks deletion

| Blocker | Why | What the person does |
|---|---|---|
| `active_trip` | A ride or delivery is requested or under way (as rider or as driver). | Finish or cancel it. |
| `unsettled_payment` | A card hold or charge is still being processed. | Wait a few minutes. |
| `unpaid_payouts` (drivers) | We still owe the driver money (transfers held because payout setup isn't finished, or failed). Deleting would cut the link to their payout account. | Finish payout setup to receive it, or contact support. Staff can delete anyway with `ignore_unpaid_payouts` and pay the amount by hand. |
| `staff_account` | The person also has admin portal access. | Another admin removes it first (`node scripts/add-staff.mjs --remove ...`), so nobody locks the portal out by accident. |

Disputed card payments do **not** block deletion: the payment records are kept anyway (below).

## What is erased at once

- Name, phone number, email (the user row stays as an anonymous id; phone and email are freed).
- All sessions (every device is signed out on its next request, not after the 15-minute token
  expires: the API now checks that the session still exists on each request), push tokens, and the
  sign-in codes sent to that phone/email.
- Saved cards: the Stripe customer is deleted.
- Rider's parcels: recipient name, phone, pickup and drop-off instructions, the public tracking link
  and the proof-of-delivery photo (the parcel still records that a photo was the proof).
- GPS trails (`trip_locations`) of all their trips.
- What they wrote when reporting a ride (`trip_reports.message`; the category, status and staff note stay).
- Drivers: their profile photo, document photos (deleted from the bucket), the data read from them, review notes, GST/HST
  and QST numbers, and the link to their Stripe payout account. The driver row is set offline and
  suspended so it can never be dispatched again. Live sockets are closed.

If Stripe or the file bucket is down, the deletion still happens and the clean-up is retried daily
(`account_deletions.pending_external`).

## What is kept, and for how long

Trip rows (dates, places, distance, fare, taxes), payments, refunds, driver transfers, receipts and
meter readings stay, linked only to the anonymous id. Permit rows keep only the document type, place,
dates and review outcome.

**Retention: 6 years after the end of the tax year.** The account's kept records are purged on
**January 1 of the 7th year after the deletion** (`account_deletions.retain_until`; deleted in 2026 →
purged on 2033-01-01). This is the longest rule that applies to us, so it is the safe choice of the 3
to 6 years Mr. Kozah approved:

- CRA, income tax and GST/HST: keep records 6 years from the end of the last tax year they relate to
  (Income Tax Act s.230(4), Excise Tax Act s.286(3)).
  [canada.ca](https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/keeping-records/where-keep-your-records-long-request-permission-destroy-them-early.html)
- Revenu Québec, QST and income tax: 6 years after the last year they relate to (Tax Administration
  Act s.35). [revenuquebec.ca](https://www.revenuquebec.ca/fr/entreprises/taxes/tpstvh-et-tvq/regles-de-base-relatives-a-lapplication-de-la-tpstvh-et-de-la-tvq/tenue-de-registres-et-pieces-justificatives/)
- City of Ottawa and CTQ trip-record rules are shorter as far as we know. **Ask the accountant and
  lawyer to confirm** nothing requires longer (e.g. an open dispute or audit); if so, raise
  `RETENTION_YEARS` in `apps/api/src/account-deletion.ts`.

The deletion log (`account_deletions`: anonymous ids, channel, dates, which staff member processed it)
has no personal data and is kept as proof of when each deletion happened.

## The purge

The API runs it daily (first run a minute after start; `ACCOUNT_PURGE=off` disables it). For every
deletion past `retain_until` it removes the account's trips with their payments, refunds, transfers,
receipts, parcels and meter readings, then the driver row (permits cascade) and the user row. Trips
the account shared with another person go too: they are past retention for everyone.

## Staff

`POST /v1/admin/users/:id/delete` (admins, not reviewers), body `{ "ignore_unpaid_payouts": false }`.
Use it for requests by email or phone; confirm the requester controls the account's phone or email
first. Set `NEXT_PUBLIC_SUPPORT_EMAIL` (admin portal build) to change the address on the web page (default transpoeze@gmail.com).

## Code

- `apps/api/src/account-deletion.ts`: blockers, deletion, retry, purge, routes.
- `db/migrations/0009_account_deletion.sql`: `deleted_at` columns, `account_deletions` table.
- `packages/client`: `auth.deletionStatus()`, `auth.requestDeletionCode()`, `auth.deleteAccount()`.
- `packages/ui/src/delete-account.tsx`: the in-app card (both apps).
- `apps/admin-portal/src/app/delete-account/page.tsx`: the public web page.
- Tests: `apps/api/test/account-deletion.test.ts`, `packages/client/test/client.test.ts`.
