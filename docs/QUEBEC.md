# Quebec: billing, taxes and CTQ reports

What TransPo does for rides that start in Quebec (Gatineau), what it still can't do, and the
questions to put to Revenu Québec, the CTQ and an accountant. Written 2026-12-09.

**Short version, Mr. Kozah:** TransPo dispatches licensed taxis paid on the meter, under a
CTQ-registered **répartiteur** (dispatcher) registration (whose registration, TransPo's or Pro Taxi's,
is question Q10). The app now keeps what Quebec asks of a
répartiteur, and of a répondant if you add that model later: the car and driver authorizations, the trip register, the quarterly CTQ trip report, French-first invoices with
GST/QST and the redevance, a Revenu Québec transaction for every invoice and refund, and each
driver's GST/QST statement. One piece can't be finished by code alone: **invoices must be sent to
Revenu Québec (MEV-WEB) by a sales-recording system that Revenu Québec certifies.** Until TransPo
gets that certification, production keeps Gatineau rides closed (a closed pilot with test cards
can open them with `QC_PILOT_WITHOUT_BILLING=1`). Ottawa rides and parcels on both sides aren't affected.

**Platform and operator (2026-12-09):** TransPo is the **platform**: it takes card payments in the app,
runs and updates the apps, and earns a fee on each paid trip. **Pro Taxi** (about 20 taxis in Gatineau,
holder of the Quebec licences) is the first **operator** on it. Quebec riders see "Pro Taxi" with
"Propulsé par TransPo" underneath; elsewhere the app is TransPo. Gatineau is the launch area (Ottawa
taxis are switched off for now). What this means legally is still open: see [section 7](#7-platform-and-operator-transpo-and-pro-taxi).
Ask Pro Taxi which certified SEV its drivers use today: plugging TransPo into that system may answer
Q1 faster than certifying TransPo itself.

---

## 1. Taxes on Quebec rides

| Item | Rule | Where in the code |
|---|---|---|
| GST 5 % + QST 9.975 % | On the fare and surcharges, and on the $0.90 redevance. CTQ taxi rates are tax-included, so the tax is backed out of the meter. | `packages/pricing/src/quote.ts` (unchanged) |
| Redevance $0.90 | Per ride, part of the price before tax; the platform remits it with its GST/QST. Charged at the published $1.05 with taxes (GST 5 ¢, QST 10 ¢), one cent more than the tax rounded to the cent: confirm with the accountant. The app's meter includes it from the start: $5.15 by day, $5.75 at night. | seed (tax profile v2), `with_tax_cents`, `redevance` report |
| Who remits GST/QST on the fare | **`driver`** (default): each licensed taxi operator is the supplier, is registered for GST/QST from the first dollar, gets the tax in their transfer and files it. **`agent`** (new, for a répondant): the driver is still the supplier on the receipt, but TransPo collects and remits the tax for them and the transfer excludes it. | `TaxRemitter` in `packages/pricing/src/settle.ts`, `QC_TAX_REMITTER` |
| Drivers' statements | Per period and driver: total collected incl. taxes, GST and QST collected, Quick Method amounts, amounts remitted to Revenu Québec for them (agent only) and paid to them. Useful to drivers in either model. | `driver-tax` report |
| Tips | Not taxed, paid to the driver in full. | unchanged |

When `agent` applies: the CTQ won't let an authorized transportation system operate while its drivers' fares
are collected electronically unless it has first sent notice of **an agreement with the Minister of
Finance** ([CTQ, répondant](https://www.ctq.gouv.qc.ca/permis-et-autorisations-de-transport/transport-remunere-de-personnes-par-automobile/repondant-dun-systeme-de-transport/)).
Under that agreement the operator "must collect the GST and QST on services you provide through their
platform" and remits it for its drivers, who still register for GST and QST from their first dollar
([Revenu Québec, drivers related to an operator under agreement](https://www.revenuquebec.ca/en/businesses/consumption-taxes/gsthst-and-qst/special-cases-gsthst-and-qst/drivers-related-to-a-transportation-system-operator-under-agreement/)).
That agreement is described for transportation system operators (répondants); we found nothing
requiring it of a répartiteur, so the default is `driver` (question Q9).

## 2. Invoices (receipts)

Every receipt line now has a French and an English label. Quebec receipts are **French first**
(`primary_language: 'fr'`); the rider app shows "TVQ 9,975 % / QST 9.975 %" style labels. Quebec ride
receipts also carry the mentions from Revenu Québec's model invoice
([exemple de facture](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/facturation-obligatoire/transport-remunere-de-personnes-facturation-obligatoire/particularites-taxi-facturation-obligatoire/exemple-de-facture-transport-remunere-de-personnes/)):

- pricing type: "Tarif calculé par taximètre" (meter) or "Tarif calculé par application" (upfront price);
- tax mention `FP`, subtotal before tax (redevance included), GST and QST numbers of the driver, GST, QST, total, tip;
- payment mention and document label ("Facture originale – Payée");
- our transaction number, the device id, and MEV-WEB's transaction number, time and **QR code** with
  "Consulter la facture en ligne";
- when MEV-WEB couldn't be reached: **"PROBLÈME DE COMMUNICATION"**, as Revenu Québec requires.

A refund on a Quebec ride is recorded as a **credit note** with its share of GST and QST.

## 3. Revenu Québec mandatory billing (MEV-WEB)

Rules ([guide IN-575.TR](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/facturation-obligatoire/transport-remunere-de-personnes-facturation-obligatoire/resume-des-obligations-facturation-obligatoire-taxi/)):
each invoice is produced by a **certified** sales-recording system (SEV) and sent to MEV-WEB at the end
of the ride; if the connection fails, it must be sent within 48 hours; each driver has a user account
and logs in and out of their shift; records are kept 6 years. Since 1 January 2026 only
"second-generation" certified systems are accepted
([list](https://www.revenuquebec.ca/fr/partenaires/produits-autorises/systemes-denregistrement-des-ventes-certifies/sev-certifies-deuxieme-generation-transport-remunere-de-personnes/)).

What is built (`apps/api/src/quebec/billing.ts`, table `qc_sales_transactions`):
- one numbered transaction per invoice and credit note, with everything needed to send it;
- a pluggable recorder (`SalesRecorder`); failures are kept as *pending*, retried every 5 minutes,
  and listed in the portal's **Québec** page with the 48-hour deadline;
- driver shifts (`driver_shifts`): going online opens one, going offline closes it.

What is **not** built: the real MEV-WEB connection. Its specifications (SW-73, SW-76) and test cases
(SW-77, SW-78) are given to registered Revenu Québec partners, and the product must pass Revenu
Québec's certification ([process](https://www.revenuquebec.ca/fr/partenaires/concepteurs-de-produits/domaines-dactivite/concepteurs-facturation-obligatoire-solution-infonuagique/certification-des-sev-concus-pour-communiquer-avec-le-mev-web/)).
Two ways forward, to decide with Revenu Québec:
1. **TransPo gets certified** as a cloud SEV in "server" mode: register as a partner, get the specs,
   I write the `mevweb` recorder against them, Revenu Québec runs the tests. Weeks to months.
2. **Drivers use a certified commercial SEV** (Hypra, VECO, Imoove, iCabbi…), as Gatineau taxi
   operators already must: the obligation is the taxi operator's. TransPo would then link to it (or
   to its API) instead of issuing the Revenu Québec invoice itself. Fastest for licensed taxis;
   costs per driver. Ask whether the invoice may come from the driver's SEV while TransPo collects the fare.

`QC_BILLING_PROVIDER`: `simulate` (development and tests: transactions are numbered and marked
SIMULATION, nothing is sent) or `off` (recorded as pending, for later sending). `mevweb` is refused
until it exists.

Exemption found: a driver registered with a répondant, identified in its app by name, photo and tax
numbers, with fares collected electronically, is exempt from the end-of-shift **report**
([dispense DIS-350.64.RA](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/facturation-obligatoire/transport-remunere-de-personnes-facturation-obligatoire/dispenses-facturation-obligatoire-taxi/dispense-rapport-des-renseignements-prescrits-taxi/)).
No exemption from the invoices themselves was found.

## 4. CTQ, SAAQ and transport ministry

From the Regulation respecting remunerated passenger transportation by automobile
([T-11.2, r. 4](https://www.legisquebec.gouv.qc.ca/en/document/cr/T-11.2,%20r.%204)):

Section numbers: **répartiteur** (registered dispatcher) first, répondant in brackets.

| Section | Duty | Built as | Portal (Québec page) |
|---|---|---|---|
| 48 [26, 28] | Répartiteur: copies of each driver's and car's authorizations. Répondant: register of cars (owner, registration record no., plate, VIN, make/model/year, odometer, taximeter, domelight, low-emission or engine, conditions checked, dates) | `vehicles` table; drivers declare their car in the driver app (Compte), staff verify it | "Automobiles à vérifier", report `vehicles` |
| 48 [27, 28] | Register of drivers (name, contact, licence file no., conditions checked, dates) | new `drivers` columns; approval stamps the registration | report `drivers` |
| [30] | Répondant only: registers shared with the SAAQ daily "by a technological means agreed on" | CSV export; the SAAQ's format is still to agree | — |
| 49 [29] | Trip register: date and time, amount billed, amount paid to the driver; keep 3 years | report `trip-register` | yes |
| 51, 52 [35, 36] | Every 3 months to the CTQ: each app-requested trip (request time, mode, licence file no., start/end time and place, billed, paid to driver, car details) | report `ctq-trips`; trips now record `started_at`, `vehicle_id`, `transport_mode` | yes |
| 53 [37] | Every 3 months to the transport ministry: adapted-car requests | report `adapted-requests` (empty until adapted cars exist) | yes |
| 50 [32-34] | Low-emission target report (répondant also: annual activity report, financial statements, low-emission target | mostly documents; the car list for the target comes from the `vehicles` report | — |

Quebec taxi drivers can't go online in taxi mode until their car is verified (`vehicle_not_registered`).

Reports are JSON or CSV (`GET /v1/admin/quebec/reports/:kind?period=2026-Q4&format=csv`), with
warnings for missing data (no licence file number, no car, no `CTQ_OPERATOR_ID`).

## 5. Open questions (to ask, not guessed)

| # | Question | Ask | Why it matters |
|---|---|---|---|
| Q1 | Certify TransPo as an SEV, or have drivers' own certified SEV issue the invoice? | Revenu Québec (partners) | Gatineau rides stay closed in production until one is in place. |
| Q2 | Does the agreement with the Minister of Finance set its own Quick Method rates? The defaults are the service rates (GST 3.6 %, QST 6.6 %); `QC_QUICK_METHOD_*` change them. | Revenu Québec, accountant | Drivers' statements. |
| Q3 | Is the redevance and its tax excluded from the driver's sales on their statement (we exclude it, since TransPo remits it)? | Accountant | Drivers' statements. |
| Q4 | Does the driver app's GPS meter count as a "taximètre" on the invoice, or must app-booked rides say "Tarif calculé par application"? The CTQ seals physical taximeters. | CTQ, Revenu Québec | Invoice wording; also affects the meter-based fare change. |
| Q5 | The CTQ trip report must follow "the model provided by the Commission on its website": we couldn't find the file; columns follow the regulation's wording. | CTQ | Format of the quarterly file. |
| Q6 | Format and channel for the daily register sharing with the SAAQ (s. 30). | SAAQ | Daily export. |
| Q7 | Is a tip added after the ride a new transaction for MEV-WEB? We don't record one (tips are untaxed). | Revenu Québec | Billing completeness. |
| Q8 | Which engines count as "low-emission" under s. 157? We count electric and plug-in hybrid. | CTQ | Register and target report. |
| Q9 | As a répartiteur collecting fares by card, does TransPo need an agreement with Revenu Québec (then `QC_TAX_REMITTER=agent`), or do drivers keep filing their own GST/QST (`driver`, the default)? | Revenu Québec, accountant | Who gets the tax on each fare. |
| Q16 | **Cross-border booked pickups.** May an Ottawa-licensed taxi pick up in Gatineau a rider who booked it (app or phone) to go back to Ottawa, without a Quebec authorization? Contrôle routier Québec said yes to CBC in 2014 ([CBC](https://www.cbc.ca/news/canada/ottawa/uber-drivers-not-welcome-in-gatineau-either-says-regulator-1.2794058)), Pro Taxi says it happens today, and we found no 2020-Act (T-11.2) text either way. Street hails by out-of-province cabs are never allowed. | CTQ | `TAXI_RETURN_PICKUP=CA-QC` (§6). |

## 6. Settings

| Variable | Meaning |
|---|---|
| `QC_BILLING_PROVIDER` | `simulate` (default in development and with `QC_PILOT_WITHOUT_BILLING=1`) or `off` (default in production). |
| `QC_PILOT_WITHOUT_BILLING` | `1` opens Quebec rides in production without certified billing; invoices are simulated (receipts say SIMULATION) so none wait for sending. **Closed pilot with test cards only.** |
| `QC_SEV_DEVICE_ID` | Device id printed on invoices (our SEV server). |
| `QC_TAX_REMITTER` | `driver` (default), `agent` or `platform`. Only the fallback now: the portal's **Paramètres** page sets it per market and per driver (§8). |
| `CTQ_OPERATOR_ID` | Identifier the CTQ gives TransPo, on the trip report. |
| `QC_QUICK_METHOD_GST`, `QC_QUICK_METHOD_QST` | Quick Method rates for drivers' statements. |
| `TAXI_RETURN_PICKUP` | Pickup sides (`CA-QC`, `CA-ON-OTTAWA`, comma-separated) where a taxi licensed across the border may take a **booked** trip back to its own side. Local drivers are offered first; trips that stay on the pickup side never go to outside drivers. Empty (code default) = every taxi stays on its own side. **Decided 2026-12-14 by Mr. Kozah: both sides on** (`CA-QC,CA-ON-OTTAWA` in the deploy templates). With `CA-ON-OTTAWA` listed, Ottawa pickups going to Gatineau open even while `TAXI_CLOSED_AREAS=CA-ON-OTTAWA` (Ottawa-only trips stay closed). |
| `EXPO_PUBLIC_MARKET` (rider app) | Market shown before a pickup is chosen. Default `CA-QC` (Pro Taxi). |
| Portal **Paramètres** | TransPo's fee, GST/QST mode, tariffs, brand and operator details, per market (database, not environment variables), with a change log (§8). |

## 7. Platform and operator: TransPo and Pro Taxi

### How it is set up

| Role | Who | In the app |
|---|---|---|
| Platform | **TransPo** (Mr. Kozah's company) | Takes the card payment (Stripe), runs the apps, keeps a **platform fee** on each paid trip, remits the redevance. Named on receipts as "Paiement perçu par / Payment collected by" (`PLATFORM_LEGAL_NAME`). |
| Operator | **Pro Taxi** (Gatineau, holds the Quebec licences) | The name Quebec riders see: top of the rider app, receipts, sign-in and parcel texts, push messages. Printed on receipts as "Exploitant / Operator" with its CTQ number once entered. |
| Supplier of the ride | Each **driver** (today's rule for licensed taxis) | Name and GST/QST numbers on the receipt; gets the fare less TransPo's fee (and the tax, unless `QC_TAX_REMITTER=agent`). |

Settings live in the database, per market (most specific jurisdiction wins), migration
`0011_markets.sql` and seed `db/seeds/0002_markets.sql`:

- **`operators`**: legal name, display name, GST/QST numbers, NEQ, CTQ number. Pro Taxi's row only
  has its name for now: enter its legal name, NEQ and CTQ number before launch.
- **`market_settings`** for `CA-QC`: brand (name "Pro Taxi", French and English tagline, "Powered by
  TransPo" on, logo URL empty so the app shows its built-in Pro Taxi logo; a URL set in the portal replaces it), the
  operator, whether receipts print it, and the **platform fee** per service.
- **Platform fee**: a percentage of the pre-tax fare and/or a flat amount per trip, separately for
  taxis and deliveries. **Quebec: 25 % of the pre-tax taxi fare and 25 % of the pre-tax delivery price, no flat amount**
  (set by Mr. Kozah, 2026-12-09); change them in the portal's **Frais plateforme**. The rider never
  pays it: it comes out of the driver's share, and is recorded on each paid trip
  (`trips.platform_fee_cents`, on the meter price actually charged) and in each driver transfer.
  The portal reports it per market, operator and service, after refunds.
- Ontario and anywhere without a market row: TransPo, with `PLATFORM_FEE_RATE`.

The rider app's build picks the market shown before a pickup is chosen (`EXPO_PUBLIC_MARKET`,
default `CA-QC`); after that the brand follows the pickup's market.

### Open questions for Pro Taxi and the accountant (not decided in code)

| # | Question | Ask | What changes with the answer |
|---|---|---|---|
| Q10 | **Who is the licensed dispatcher (répartiteur) under the CTQ** for rides booked in the app: Pro Taxi's existing registration, or must TransPo register too? Does Pro Taxi's registration cover requests received through a third party's app? | CTQ, Pro Taxi | Whose number goes on the CTQ reports (`CTQ_OPERATOR_ID`) and on receipts (operator's CTQ number). No code change. |
| Q11 | **Who is the merchant of record on Stripe**: TransPo (today: TransPo's Stripe account collects and pays drivers through Connect), or Pro Taxi's own account? | Accountant, Stripe | TransPo as merchant: as built. Pro Taxi as merchant: Pro Taxi gets the Stripe account and TransPo bills it the fee (Stripe "application fee" on Pro Taxi's account), a payments change of a few days. The card statement shows the merchant's name. |
| Q12 | **How GST/QST are invoiced on the fare**: does each driver stay the supplier (portal **Paramètres**, "Le chauffeur remet"), does Pro Taxi become the supplier of all its rides, or does TransPo collect and remit under an agreement (`agent`, Q9)? | Accountant, Revenu Québec | `driver`/`agent`/`platform` are settings. Pro Taxi as supplier would mean paying Pro Taxi instead of each driver (Pro Taxi then pays its drivers): not built, small to add once decided. |
| Q13 | **How TransPo's fee is invoiced and taxed**: the fee is a service TransPo supplies to the driver (or to Pro Taxi), normally with GST/QST charged to them. Who is invoiced, monthly statement or per trip, and is it shown to drivers as a deduction or as a separate invoice? The rate is decided (25 % taxi, 25 % delivery). | Accountant, Pro Taxi | Today the fee is deducted before the transfer and shown in the transfer breakdown, with no tax on it. Adding GST/QST on the fee, or a monthly fee invoice to drivers or Pro Taxi, is a small follow-up. |
| Q14 | **Must Pro Taxi appear on rider receipts**, and with which details (legal name, NEQ, CTQ number)? Can the app show "Pro Taxi" while the receipt names TransPo as payee? | Accountant, CTQ, lawyer | Receipts print "Exploitant : Pro Taxi" now (`receipt.show_operator`); turn it off or add numbers in the database. |
| Q15 | **Agreement between TransPo and Pro Taxi**: the fee, who supports refunds and chargebacks, who owns the rider data and the brand on the stores (the store listing is "TransPo" or "Pro Taxi"?), and what happens if either leaves. | Lawyer | The store app name; data and brand settings. |

## 8. Business settings in the portal (Paramètres)

Mr. Kozah asked (2026-12-09) that business settings be changed in the admin portal rather than in code or
environment variables. The portal's **Paramètres** page edits, per market:

| Setting | Where it is stored | When a change applies |
|---|---|---|
| TransPo's fee (% and flat amount, taxi and delivery) | `market_settings.platform_fee` (new version) | Trips booked after the change |
| GST/QST: who remits the tax on fares | `market_settings.tax.remitter` (new version); per-driver exception in `drivers.tax_remitter` (page **Chauffeurs**) | Trips completed after the change |
| Brand (name, taglines, colour, logo, "Propulsé par TransPo") and printing the operator on receipts | `market_settings.brand`, `.receipt` (new version) | Next app load / trips booked after |
| Operator details (legal name, GST/QST numbers, NEQ, CTQ number) | `operators` (in place) | Next receipt |
| Taxi meter rates (estimates) and parcel prices (base, per km, minimum, demand cap) | `tariff_profiles` (new version from now) | Quotes from now; meters already running keep their version |

Every save writes a line in `settings_changes`: who, when, the value before and after, and the reason typed.
The page shows the latest 50; `GET /v1/admin/settings/changes` returns more. Only staff with the `admin`
role can save; `reviewer` staff can read. Checks: fee 0 to 50 % and 0 to $100 flat; taxis keep no dynamic
pricing (demand multiplier and period multiplier stay 1.0); tariff amounts within sane ranges (no $410 base
fare by typo); brand colour `#RRGGBB`, logo `https://`; tax numbers in CRA / Revenu Québec format.

### GST/QST mode

The three modes, in the words used in the portal and in the driver contract drafts:

| Portal | Value | Rider receipt names | Driver's transfer | Who files with Revenu Québec |
|---|---|---|---|---|
| Le chauffeur remet la TPS/TVQ (option B) | `driver` | the driver and their GST/QST numbers | fare share **plus** the GST/QST | the driver |
| TransPo remet la TPS/TVQ pour le chauffeur (option A) | `agent` | the driver (still the supplier) | fare share without the tax | TransPo, for the driver (needs the agreement in Q9) |
| TransPo est le fournisseur | `platform` | TransPo and its numbers (`PLATFORM_GST_HST_NUMBER`, `PLATFORM_QST_NUMBER`) | fare share without the tax | TransPo, as its own sale |

Order of precedence for a trip: the driver's own exception, then the market's setting, then the environment
(`QC_TAX_REMITTER` in Quebec, `PAYMENTS_TAX_REMITTER` elsewhere). With nothing set in the portal the code
behaves exactly as before (`driver` unless the environment says otherwise). **No legal choice was made in
code**: which mode is right is Q9/Q12 above, for the accountant and Revenu Québec.

The mode is decided once per trip, when its receipt is issued, and stored in `trips.tax_remitter`. The
receipt, the driver's transfer (its breakdown carries `tax_remitter`) and the driver's GST/QST statement
all read that stored value, so changing the setting never makes an old receipt disagree with its payout.
The **Relevés TPS/TVQ des chauffeurs** report now splits, per driver, the tax TransPo remitted for them
(`montant_remis_a_revenu_quebec`) from the tax paid out to them that they must remit themselves
(`tps_tvq_versees_au_chauffeur_a_remettre_par_lui`). Trips settled with TransPo as supplier are TransPo's
sales and are left out of the drivers' statements (a warning gives their count). The driver app's payouts
card tells each driver which mode applies to them.

Open (new):

| # | Question | Ask | What changes |
|---|---|---|---|
| Q16 | If TransPo remits for some drivers and not others (per-driver exceptions), is that acceptable under the agreement with Revenu Québec, or must one mode apply to all drivers of a market? | Accountant, Revenu Québec | Staff simply stop using per-driver exceptions; nothing to build. |
| Q17 | Changing the mode mid-period: which trips go on which return? Today each trip follows the mode in force when it completed. | Accountant | Nothing if confirmed; otherwise change at a period boundary only. |

