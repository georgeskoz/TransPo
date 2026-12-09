# Quebec: billing, taxes and CTQ reports

What TransPo does for rides that start in Quebec (Gatineau), what it still can't do, and the
questions to put to Revenu Québec, the CTQ and an accountant. Written 2026-12-09.

**Short version, Mr. Kozah:** you chose to run TransPo as a CTQ-registered **répartiteur**
(dispatcher) for licensed taxis paid on the meter. The app now keeps what Quebec asks of a
répartiteur, and of a répondant if you add that model later: the car and driver authorizations, the trip register, the quarterly CTQ trip report, French-first invoices with
GST/QST and the redevance, a Revenu Québec transaction for every invoice and refund, and each
driver's GST/QST statement. One piece can't be finished by code alone: **invoices must be sent to
Revenu Québec (MEV-WEB) by a sales-recording system that Revenu Québec certifies.** Until TransPo
gets that certification, production keeps Gatineau rides closed (a closed pilot with test cards
can open them with `QC_PILOT_WITHOUT_BILLING=1`). Ottawa rides and parcels on both sides aren't affected.

**Operator (2026-12-09):** Pro Taxi, which holds the Quebec licences, runs TransPo, and Gatineau is the
launch area (Ottawa taxis are switched off for now). Ask Pro Taxi which certified SEV its drivers use
today: plugging TransPo into that system may answer Q1 faster than certifying TransPo itself.

---

## 1. Taxes on Quebec rides

| Item | Rule | Where in the code |
|---|---|---|
| GST 5 % + QST 9.975 % | On the fare and surcharges, and on the $0.90 redevance. CTQ taxi rates are tax-included, so the tax is backed out of the meter. | `packages/pricing/src/quote.ts` (unchanged) |
| Redevance $0.90 | Per ride, part of the price before tax; the platform remits it with its GST/QST. | seed, `redevance` report |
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

## 6. Settings

| Variable | Meaning |
|---|---|
| `QC_BILLING_PROVIDER` | `simulate` (default in development) or `off` (default in production). |
| `QC_PILOT_WITHOUT_BILLING` | `1` opens Quebec rides in production without certified billing. **Closed pilot with test cards only.** |
| `QC_SEV_DEVICE_ID` | Device id printed on invoices (our SEV server). |
| `QC_TAX_REMITTER` | `driver` (default), `agent` or `platform`. |
| `CTQ_OPERATOR_ID` | Identifier the CTQ gives TransPo, on the trip report. |
| `QC_QUICK_METHOD_GST`, `QC_QUICK_METHOD_QST` | Quick Method rates for drivers' statements. |
