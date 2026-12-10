# Legal documents (drafts)

> **Every document here is a DRAFT to be reviewed by a Quebec lawyer** (and, for the Ontario texts, a lawyer licensed in Ontario) **before launch. None of it is legal advice.** Text in [square brackets] must be completed.

| Id | Document | Who accepts it | Market |
|---|---|---|---|
| `terms-rider` | Terms of Use (riders and senders) | Riders | Everywhere |
| `privacy-qc` | Privacy Policy (Quebec, Law 25) | Riders and drivers | Quebec |
| `privacy-ca` | Privacy Policy (Ontario and rest of Canada, PIPEDA) | Riders and drivers | Elsewhere |
| `terms-driver-qc` | Driver and Courier Terms (Quebec) | Drivers and couriers | Quebec |
| `terms-driver-ca` | Driver and Courier Terms (Ontario and rest of Canada) | Drivers and couriers | Elsewhere |
| `driver-contract-qc` | Driver Contract between TransPo, Pro Taxi and the Driver | Drivers | Quebec |

Each exists in French (`fr/`) and English (`en/`). In Quebec the French version prevails.

## Where they show up

- **Apps:** route `/legal/<id>` in the rider and driver apps (readable before sign-in, from sign-up), and a "Documents juridiques / Legal documents" card in the Account tab of both apps (`packages/ui/src/legal.tsx`).
- **Web (public, no sign-in):** `https://<admin domain>/legal` and `/legal/<id>` (`?lang=en` for English). Use these URLs in the App Store and Google Play listings and on receipts.
- **Acceptance:** recorded per user, document and version at sign-up, and asked again when a version changes (consent step and `user_consents` table, built in the sign-up PR). Which documents each person must accept: `requiredLegalDocs(role, market)` in `packages/client/src/legal.ts`.

## Changing a document

1. Edit `fr/<id>.md` and `en/<id>.md`, and put the new date on the `Version` line of both.
2. Put the same date in the document's `version` in `packages/client/src/legal.ts`.
3. Run `node scripts/build-legal.mjs` (copies the texts into `packages/client/src/legal-texts.ts`; the tests fail if you forget).
4. Everyone the document applies to is asked to accept the new version the next time they open the app.

## GST/QST in the driver contract

The contract and Quebec driver terms describe the two options as marked choices: **Option A**, TransPo collects and remits GST/QST to Revenu Québec on the driver's behalf (admin setting `agent`), and **Option B**, the tax is paid out to the driver, who remits it (`driver`, the default). The option in force is the per-market setting in the admin portal ("TPS/TVQ : qui remet à Revenu Québec ?", with a per-driver override), shown on the driver's payouts screen and GST/QST statement. The contract promises 30 days' notice before a switch. `platform` (TransPo as supplier) is not offered to drivers.

## Open legal questions (for the lawyer, accountant and authorities)

| # | Question | Ask | Where it shows in the drafts |
|---|---|---|---|
| L1 | **Charter of the French language** (Bill 96): contracts of adhesion must be given in French first, and English is binding only if the parties ask for it after seeing the French. Is in-app acceptance with French shown first and an English toggle enough? Do the store listings, receipts and SMS need French first in Quebec? | Lawyer | Header of every Quebec text; contract §15.3. |
| L2 | **CTQ: who is the dispatcher (répartiteur) or authorized system operator (répondant)** for app rides: Pro Taxi's registration, or must TransPo register too? Is the phone GPS meter an accepted taximeter? (QUEBEC.md Q10, Q4) | CTQ, Pro Taxi | Contract §2 and §4.6. |
| L3 | **Revenu Québec:** does Option A (TransPo remits GST/QST for drivers) need a written agreement, and is it allowed for a dispatcher? Mandatory billing (SEV) for app rides. How is TransPo's 25% fee invoiced and taxed? (Q9, Q1, Q13) | Revenu Québec, accountant | Contract §7; driver terms §5–6. |
| L4 | **Merchant of record:** TransPo (as built) or Pro Taxi? Does TransPo collect as the driver's payment agent? (Q11) | Accountant, Stripe, lawyer | Contract §6.1; rider terms §1, §8. |
| L5 | **Which legal entity is "TransPo"** (Eze Tech Inc, Spotsvault or a new company), with its NEQ, GST/QST numbers and the **person in charge of personal information** (Law 25 requires the title and contact to be published). | Mr. Kozah | Every document's identity block; privacy §1. |
| L6 | **Driver status:** independent worker under Quebec labour standards and CNESST rules? In Ontario the *Digital Platform Workers' Rights Act, 2022* applies to ride and delivery platforms (minimum pay per assignment, two weeks' notice of removal). | Lawyer (QC and ON) | Driver terms §1. |
| L7 | **TransPo–Pro Taxi framework agreement:** Pro Taxi's share or dues, refunds and chargebacks, rider data ownership, brand and store listing, exit. (Q15) | Lawyer, Pro Taxi | Contract §6.3, §13.4. |
| L8 | **Insurance minimums** for taxi and delivery use in Quebec and Ontario, and TransPo's own liability and cyber cover. | Broker, lawyer | Contract §9; driver terms §7 / §6. |
| L9 | **Law 25 details:** privacy impact assessments for US providers (Twilio, Google/Mapbox, Stripe, SendGrid); minimum age (18, or 14+ with parental consent); retention of GPS trails while an account is open. | Lawyer | Privacy §6, §7, §10. |
| L10 | **Rider terms under the Consumer Protection Act:** card hold above the estimate, parcel liability cap and prohibited items, cancellation of a delivery after pickup. | Lawyer | Rider terms §3, §5, §7. |
