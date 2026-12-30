# Payments

Riders pay by card through Stripe. Drivers are paid through Stripe Connect. TransPo never sees or
stores a card number: the apps send cards straight to Stripe, and the database keeps only Stripe
ids, statuses and amounts in cents.

![Rider app: saved cards](screenshots/rider-payment-cards.png)
![Admin portal: payment, driver payout, refund and receipt for one trip](screenshots/admin-payments.png)

## How money moves

| When | What happens |
| --- | --- |
| Rider saves a card | The rider app opens Stripe's card sheet (PaymentSheet in setup mode). The card is saved to the rider's Stripe customer for later charges. |
| Booking | The API puts a **hold** on the rider's default card. **Parcels:** the upfront total (fare, fees, tax and the tip chosen at booking). **Taxis:** the trip is paid on the meter, so the quote is only an estimate; the hold is the estimate plus room for traffic and detours (25%, at least $10, rounded up to the dollar; `meterHoldCents`). The rider app shows the estimate as a range and the hold amount. No driver gets an offer until the hold succeeds. If the bank asks for 3-D Secure, the app runs it and calls `POST /v1/trips/:id/payment/confirm`. A declined card cancels the booking (402 `payment_declined`). |
| Booking in cash (taxi) | The rider picks **Cash** or **Card** when booking (`payment_method` on `POST /v1/trips`; no value = card). Cash needs no saved card and makes no hold; the ride goes only to drivers who accept cash (driver Preferences). At drop-off the meter fare is recorded as paid in cash, whichever button ends the ride: cash receipt, no in-app tip, no promo code, no transfer. TransPo's part of the cash (fee and the tax on it, regulatory fee, and the fare's tax when TransPo files it) is kept in `trips.cash_due_cents` and comes off the driver's next card payouts (`driver_transfers.cash_offset_cents`), never off tips; the driver's earnings count only their share of the cash. Cash rides from before migration 0052 are left as they were. Deliveries are card only (400 `cash_taxi_only`). |
| Drop-off | The API **captures** the final price, and the rest of the hold is released. **Taxi:** the rider pays the **meter**. The driver app's meter starts at "Start trip", runs on GPS (also in the background), and its reading is sent with the drop-off. The API checks it against the GPS trail it recorded since the start (see below) and charges the checked reading at the trip's tariff, plus the tip chosen at booking. If the meter ends **above the hold**, the hold is captured in full and the difference is charged right away to the same card as a second payment (`fare_extra`). **Parcels:** the upfront price is final. |
| Right after capture | An immutable **receipt** is stored (sequential number, itemised lines, taxes, the tax numbers of whoever files the tax). Then the driver's share is **transferred** to their Stripe account. |
| Cancellation / nobody took it | The hold is released in full. No cancellation fee, by design (taxis don't charge one). |
| Tip after the trip | `POST /v1/trips/:id/tip` charges the card right away. All of the tip goes to the driver (voluntary tips are not taxable). |
| Refund (staff) | Admin portal → Paiements, or `POST /v1/admin/trips/:id/refunds`. Full or partial. By default the same share is taken back from the driver's transfer. Untick it and the platform absorbs the refund. Refunds appear next to the receipt and never change it. |

Stripe calls carry idempotency keys, so a retry never charges or pays twice. Funds flow is
Stripe's **separate charges and transfers**. The rider is charged on the TransPo account, and each
transfer is tied to its charge (`source_transaction`), so a driver is never paid before the rider's
money is available.

### Checking the meter

The phone's reading is used when the server's own GPS trail backs it up (`checkMeter` in
`packages/pricing/src/meter.ts`). The trail is sampled (about one point every 10 s / 20 m) and
joins points in straight lines, so it reads a little short: the phone may exceed it by 15% + 500 m
of distance and 3 minutes of waiting. Above that, the reading is cut down to that limit. Neither
can exceed the time between "Start trip" and drop-off (waiting) or 130 km/h on average (distance).
With no phone reading the trail is used; with no trail, the phone reading capped by the time. The
result is stored on the trip (`trips.meter`: phone reading, trail reading, charged reading and
`source`), and readings that were cut down are logged for staff.

When a ride crosses a tariff change (day 05:00–22:59, night 23:00–04:59 under the CTQ tariff), the
meter counts each period separately: the base fare comes from the period at pickup, and each
kilometre and minute of waiting is charged at the rate in force when it was driven
(`meterByPeriod` / `blendTariff` in `packages/pricing/src/periods.ts`). The driver app shows the
night label when it applies, and sends its running reading every 10 s; the server forwards it to the
rider at most every 5 s, so the rider sees the meter running in the app.

If the extra charge fails (card declined after the trip), the rider owes the difference: it shows
in the admin portal, the driver's share above the hold waits, and nothing is retried automatically.

### The driver's share

```
driver share = fare + surcharges − TransPo platform fee      (market's rate × pre-tax fare + flat amount)
             − GST/QST (HST) on the platform fee            (on by default; market_settings.tax.fee_tax = false turns it off)
             + sales tax on the fare                         (only when the remitter is `driver`)
             + tip
```

TransPo charges sales tax on top of its fee (decided by Mr. Kozah, 2026-12-12; in Quebec 25 % fee + GST 5 % + QST 9.975 % of
that fee). TransPo remits it; registered drivers claim it back as input tax credits, and their statement in the admin
portal (Comptabilité → Chauffeurs) shows it. The amounts are kept in the transfer breakdown (`platform_fee_taxes`).
**Have the accountant confirm before launch.**

Regulatory fees (Quebec $0.90 redevance) and the GST/QST on them stay with the platform, which
remits them. When a taxi meter ran above the hold, the share is paid in two transfers: from the
fare charge, then the rest from the `fare_extra` charge (a transfer can't exceed its charge).

`PAYMENTS_TAX_REMITTER=driver` (the default) means the driver is the supplier and files the GST/HST
(and QST) collected on their fares, as CRA requires of taxi and ride-share drivers from their
first dollar. The receipt then shows the driver's tax numbers, which they enter in the driver app
(Compte → Versements). `platform` means TransPo files the tax (for example under an agency
arrangement). Drivers then receive no tax, and receipts show TransPo's numbers.
`agent` means the driver is the supplier (their numbers on the receipt) but TransPo collects and
remits the tax for them. **Quebec rides use `QC_TAX_REMITTER`** (default `driver`: licensed taxi operators file their own
GST/QST; `agent` if TransPo becomes a répondant under agreement with Revenu Québec), see [QUEBEC.md](QUEBEC.md).
**Have your accountant confirm which applies in Ontario before launch.**

### Drivers who haven't finished payout setup

Their earnings are kept as **held** transfers. They are sent automatically as soon as Stripe tells
us the account can receive transfers (the `account.updated` webhook), or when the driver taps
"Actualiser" after onboarding.

### Driver app: Menu → Payouts

The driver picks **Bank account** (recommended, free) or **Debit card**, then taps *Continue with Stripe*
and adds it in Stripe's secure form with an identity check. Back in the app the screen shows the status
(active, not set up, setup not finished, Stripe needs information), **where the money goes** (bank name or
card brand + last 4 digits, read from Stripe's `external_accounts`, stored in
`driver_payout_accounts.payout_destination`, migration 0040), what was paid and what is waiting, and opens
the driver's Stripe Express space to change the bank account or card or see the payout history.
When the API has no Stripe keys the screen says payouts aren't switched on yet (earnings are kept).

## What you need to set up (Mr. Kozah)

1. **A Stripe account for the business**: country Canada, currency CAD, at https://dashboard.stripe.com/register.
   Everything works in **test mode** first. You don't need to activate the account for real payments until launch.
2. **API keys** (Developers → API keys, in test mode): put `sk_test_…` in `STRIPE_SECRET_KEY` on the
   API server and `pk_test_…` in `STRIPE_PUBLISHABLE_KEY`. The API refuses a live key (`sk_live_…`)
   unless `STRIPE_ALLOW_LIVE=1`, so a test setup can't charge real cards by mistake.
3. **Turn on Connect** (Connect → Get started). Choose a *marketplace* platform where the platform
   collects payments and pays out sellers. Complete the **platform profile**. TransPo creates driver
   accounts with the Express Dashboard, Stripe collecting identity details, and the platform paying
   Stripe fees and owning losses (refunds and chargebacks are debited from TransPo's balance). Stripe
   asks you to acknowledge that responsibility in the platform profile.
   In Connect → Settings → Branding, add the TransPo name, icon and colour that drivers see during onboarding.
   **Let drivers choose a debit card:** in Settings → Connect → Payouts → External accounts
   (https://dashboard.stripe.com/settings/connect/payouts/external_accounts), set **Allow debit cards?** to yes.
   Without it, Stripe's form only offers a bank account. In Canada Stripe pays out only to a non-prepaid
   Visa or Mastercard **debit** card issued by a Canadian bank; credit cards can't receive payouts.
4. **Webhooks** (Workbench → Webhooks → Add destination). Stripe sends each scope to its own destination
   with its own signing secret, so create **two**, both to `https://<api-host>/v1/payments/webhook`:
   - *Events from: Your account*: `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`,
     `payment_intent.payment_failed`, `payment_intent.canceled`, `refund.updated`, `refund.failed`,
     `charge.dispute.created`. Its secret (`whsec_…`) goes in `STRIPE_WEBHOOK_SECRET`.
   - *Events from: Connected accounts*: `account.updated` (drivers' payout accounts). Its secret goes in
     `STRIPE_CONNECT_WEBHOOK_SECRET` (required in production).
   The API accepts an event signed with either secret.
   For local testing: `stripe listen --forward-to localhost:3000/v1/payments/webhook` prints a secret to use.
5. **Your own tax numbers** for receipts: `PLATFORM_LEGAL_NAME`, `PLATFORM_GST_HST_NUMBER`, `PLATFORM_QST_NUMBER`.
6. **Platform fee**: set per market in the admin portal (**Frais plateforme**): a percentage of the pre-tax
   fare and/or a flat amount, separately for taxis and deliveries. Quebec: 25 % on taxis and 25 % on
   deliveries. `PLATFORM_FEE_RATE` (for example
   `0.20`) applies where no market is set up (default 0). Each trip keeps the fee it was booked under;
   `trips.platform_fee_cents` holds the fee on the price actually charged.
7. **Apple Pay in the rider app** (see "Apple Pay" below). Google Pay in the Android app is not built yet.
   The street-hail pay page (QR code) needs none of this: Stripe's hosted page offers both by itself.

### Apple Pay

The rider picks Apple Pay once, in the card sheet ("Add a card or Apple Pay"). Stripe keeps it like a saved card, so holds,
the meter, tips and refunds work the same. It shows as "Apple Pay (Visa •••• 1234)". Apple Pay stays hidden until the
server has the account's merchant id, so set that last:

1. Apple Developer → Identifiers → Merchant IDs: `merchant.ca.transpo` must exist (it is in `apps/rider-app/app.json`).
2. Stripe → Settings → iOS certificates (https://dashboard.stripe.com/settings/ios_certificates) → **Add new application**: download the CSR file.
3. Apple → that merchant id → *Apple Pay Payment Processing Certificate* → **Create Certificate**: upload the CSR, download the `.cer`.
4. Upload the `.cer` in the same Stripe page.
5. On the API server: `STRIPE_APPLE_PAY_MERCHANT_ID=merchant.ca.transpo`, then restart. The certificate lasts 25 months.

**Separate deliveries account:** Apple allows one active certificate per merchant id, and each Stripe account issues its own, so the
second account needs its own id (`merchant.ca.transpo.parcel`). Create it, tick it under the App ID `ca.transpo.rider` → Apple Pay, renew the
app's provisioning profile (`eas credentials`), list both ids in `app.json` (`"merchantIdentifier": ["merchant.ca.transpo", "merchant.ca.transpo.parcel"]`)
and make a new build. Repeat steps 2 to 4 in that account, then set `STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID`. Do not add the id to `app.json` before
the profile is renewed: the build would fail. With one Stripe account, `merchant.ca.transpo` covers rides and deliveries.

To test with Stripe test keys, use a real card in Wallet on a real iPhone: Stripe returns a test card and charges nothing.

### Two Stripe accounts: taxi rides and parcel deliveries

Rides and deliveries can be paid through two **separate** Stripe accounts (for example one per company).
Set up the second account exactly like the first (steps 1 to 4: Canada/CAD, Connect, two webhook destinations
to the same `https://<api-host>/v1/payments/webhook`), then put its keys in the `STRIPE_PARCEL_*` settings:

| Main account (taxi rides) | Deliveries account |
| --- | --- |
| `STRIPE_SECRET_KEY` | `STRIPE_PARCEL_SECRET_KEY` |
| `STRIPE_PUBLISHABLE_KEY` | `STRIPE_PARCEL_PUBLISHABLE_KEY` |
| `STRIPE_WEBHOOK_SECRET` | `STRIPE_PARCEL_WEBHOOK_SECRET` |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET` |
| `STRIPE_ACCOUNT_LABEL` (optional name for staff) | `STRIPE_PARCEL_ACCOUNT_LABEL` |

Without `STRIPE_PARCEL_SECRET_KEY`, everything stays on the main account, as before. The API refuses to start
if the parcel key is the same as the main one, if one is a test key and the other live, or if `STRIPE_PARCEL_*`
lines are set without the secret key. In production all four parcel settings are required once the key is set.

What changes with two accounts:

- **Riders** have a Stripe customer and saved cards in each account (a card saved in one account can't be charged
  by the other). The rider app's Account screen shows "Cards for taxi rides" and "Cards for parcel deliveries".
  Booking a parcel without a delivery card answers 402 `no_payment_method` with `stripe_account: "parcel"`.
- **Every payment** (fare, meter top-up, tip) is charged on the account of its trip type, and stored with it
  (`payments.stripe_account`). Captures, refunds, transfers and reversals go through the same account.
- **Drivers** who do both rides and deliveries set up payouts twice (one Connect account per platform account);
  delivery-only drivers only the deliveries one. The driver app shows one setup per account. Earnings are held
  per account until that account's payout setup is finished.
- **Webhooks**: both accounts send to the same URL; the signing secret that verifies an event tells which account
  sent it.
- **Staff**: admin **Paramètres → Comptes Stripe** shows which account takes which service, its name at Stripe,
  test or live mode, and whether each webhook secret is set (never a key). **Comptabilité → Stripe** reconciles
  each account on its own (pick the account at the top). **Versements** shows one row per driver and account,
  and the ledger CSV has a `compte_stripe` column.

Existing payments, cards and payout accounts belong to the main account (migration `0018_stripe_accounts.sql`).
If you add the deliveries account after riders already saved cards, they add a card again for deliveries.

### Test cards

In test mode, use `4242 4242 4242 4242` (approves), `4000 0000 0000 0002` (declines) and
`4000 0027 6000 3184` (asks for 3-D Secure), with any future expiry date and any CVC. In the
Stripe-hosted driver onboarding, test mode also offers test bank accounts and identity values.

Without any Stripe account, `PAYMENTS_PROVIDER=fake` runs the whole flow against an in-memory
stand-in. The rider app then shows "Ajouter une carte de test" instead of Stripe's card sheet.

## Settings (`.env`)

| Variable | Meaning |
| --- | --- |
| `PAYMENTS_PROVIDER` | `stripe`, `fake` (local only) or `off`. Default: `stripe` when `STRIPE_SECRET_KEY` is set, else `off`. With `off`, bookings need no card (as before). Production must use `stripe`. |
| `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET` / `STRIPE_CONNECT_WEBHOOK_SECRET` | From the Stripe Dashboard (two webhook destinations, step 4). |
| `STRIPE_PARCEL_SECRET_KEY` / `STRIPE_PARCEL_PUBLISHABLE_KEY` / `STRIPE_PARCEL_WEBHOOK_SECRET` / `STRIPE_PARCEL_CONNECT_WEBHOOK_SECRET` | Optional separate Stripe account for parcel deliveries (see "Two Stripe accounts"). |
| `STRIPE_ACCOUNT_LABEL` / `STRIPE_PARCEL_ACCOUNT_LABEL` | Optional names shown to staff for each account. |
| `STRIPE_APPLE_PAY_MERCHANT_ID` / `STRIPE_PARCEL_APPLE_PAY_MERCHANT_ID` | Turns on Apple Pay in the rider app for that account (see "Apple Pay"). Empty = cards only. |
| `PAYMENTS_FAKE_PARCEL_ACCOUNT` | `1` with `PAYMENTS_PROVIDER=fake`: simulates the separate deliveries account locally. |
| `STRIPE_ALLOW_LIVE` | `1` to accept `sk_live_` keys (both accounts). |
| `PAYMENTS_TAX_REMITTER` | `driver` (default), `platform` or `agent`, see above. Ontario and the rest of Canada. Fallback only: the portal's **Paramètres** page sets the mode per market and per driver (docs/QUEBEC.md §8). |
| `QC_TAX_REMITTER` | Same, for rides that start in Quebec. Default `driver` (see [QUEBEC.md](QUEBEC.md)). |
| `PLATFORM_FEE_RATE` | Platform fee as a fraction of the pre-tax fare, for places without market settings (portal **Frais plateforme**). |
| `PLATFORM_LEGAL_NAME`, `PLATFORM_GST_HST_NUMBER`, `PLATFORM_QST_NUMBER` | Printed on receipts. |
| `DRIVER_PAYOUT_RETURN_URL`, `DRIVER_PAYOUT_REFRESH_URL` | Where Stripe sends drivers after onboarding. Default `transpodriver://payouts`. Use an `https://` page if Stripe refuses the app scheme. |

## API

| Route | Who | |
| --- | --- | --- |
| `GET /v1/payments/config` | anyone | Whether payments are on, and the publishable key |
| `POST /v1/payments/setup` | rider | Secrets for the card sheet |
| `GET /v1/payments/methods` · `POST …/:id/default` · `DELETE …/:id` | rider | Saved cards |
| `POST /v1/trips` | rider | Now also holds the fare (`payment` in the response, 402 `no_payment_method` / `payment_declined`) |
| `POST /v1/trips/:id/payment/confirm` | rider | After 3-D Secure |
| `POST /v1/trips/:id/status` | driver | `completed` captures. Taxis send `meter: { distance_m, wait_seconds }` from the phone meter |
| `GET /v1/trips/:id/meter` | the trip's driver | Tariff and tax rules the trip was booked under, for the live meter on the phone |
| `POST /v1/trips/:id/tip` | rider | Tip after the trip |
| `GET /v1/trips/:id/receipt` | rider, the trip's driver, staff | Receipt + tips + refunds |
| `GET /v1/drivers/me/payouts` · `POST …/onboarding` · `POST …/refresh` · `POST …/dashboard` | driver | Stripe payout setup and status |
| `PUT /v1/drivers/me/tax-numbers` | driver | GST/HST and QST numbers for receipts |
| `GET /v1/admin/trips/:id/payments` · `POST /v1/admin/trips/:id/refunds` · `POST /v1/admin/payouts/retry` | staff | |
| `POST /v1/payments/webhook` | Stripe | Signature-checked |

## Not built yet

- **A day/night tariff change during a trip.** A trip is metered at the tariff in force at booking
  (for example a Gatineau ride booked at 22:50 stays on the day rate after 23:00).
- **Live meter for the rider.** The rider sees the estimate during the ride and the metered fare on the receipt.
- **Refunding a `fare_extra` charge from the portal.** The API accepts `kind: "fare_extra"`; the portal refunds the main fare only.
- **Scheduled rides more than 7 days ahead.** A card hold lasts about 7 days. Those trips will need a
  new hold closer to pickup when the scheduler is built.
- **A card form in the web build of the rider app.** Cards are added in the iOS and Android apps (Stripe's native sheet).
- **Emailed receipts.** Receipts are in the app and the API. Sending them by email (SendGrid) is a small follow-up.
- **Revenu Québec receipt transmission** (`receipts.transmitted_at`) for Quebec taxi trips.
