# Driver Contract: TransPo, Pro Taxi and the Driver

Version 2026-12-09

> **DRAFT, to be reviewed by a Quebec lawyer before use. This document is not legal advice.** Text in [square brackets] must be completed. Under the Charter of the French language, this contract of adhesion is presented in French first; the parties may agree to be bound by the English version only after the French version has been provided. The French version prevails.

**Between:**

1. **TransPo**, [legal name], [address], NEQ [number], GST [number], QST [number] ("**TransPo**");
2. **Pro Taxi**, [legal name], [address], NEQ [number], CTQ registration as dispatcher [number] ("**Pro Taxi**");
3. **The Driver** identified in the driver app (name, phone, driver authorization number), who accepts this contract electronically ("**the Driver**").

## 1. Purpose

This contract sets out how the Driver gives **taxi rides in Quebec** that are requested through the TransPo app shown to riders as "Pro Taxi, powered by TransPo", and how the fares are collected, shared and taxed. Parcel deliveries are governed by the Driver and Courier Terms (Quebec) only.

## 2. Roles

| Party | Role |
|---|---|
| **TransPo** | Provides and maintains the rider and driver apps, the GPS meter in the driver app, dispatch technology, card payments (through Stripe) and payouts; keeps the trip and billing records; produces the reports Pro Taxi needs for the authorities. |
| **Pro Taxi** | Holds the authorizations and registrations required by the *Act respecting remunerated passenger transportation by automobile* (CQLR c. T-11.2) under which the rides are dispatched; admits drivers and vehicles to its service; keeps the registers and files the reports required by the CTQ and the SAAQ; handles rider complaints about the service. [Lawyer: confirm whether Pro Taxi acts as dispatcher (répartiteur) or authorized system operator (répondant), and whether TransPo must also register: open question Q10.] |
| **The Driver** | An independent self-employed worker who gives the rides with their own authorized vehicle (or a vehicle they are authorized to use), at their own expense and risk, when they choose to be online. |

Nothing in this contract creates an employment relationship, partnership or joint venture between the parties.

## 3. Driver's conditions

The Driver must hold at all times, and provide in the app: a valid Quebec driver's licence of the required class; the driver qualification issued under T-11.2; an authorized, registered and inspected vehicle entered in Pro Taxi's register; the insurance in section 9; GST and QST registration numbers. The Driver informs TransPo and Pro Taxi **at once** of any suspension, expiry, accident, offence or change. Pro Taxi and TransPo may check these documents at any time.

## 4. Rides and the meter

1. The Driver is free to go online or not and to accept or decline offers. Once a ride is accepted, the Driver goes to the pickup point without delay.
2. The Driver starts the **meter in the driver app** at pickup and stops it at drop-off. The fare is the rate set by the **Commission des transports du Québec**, including the regulatory charge per ride. No other price, supplement or cash payment may be requested for an app ride.
3. The app shows riders an estimate only. The meter amount is the fare.
4. TransPo compares the meter with the GPS trail. A gap may lead to a fare adjustment for the rider and a review with the Driver.
5. Rides booked in the app are picked up **only in Quebec**, unless TransPo's settings and the law allow otherwise.
6. [Lawyer: confirm the app's GPS meter is accepted as the taximeter for these rides, or whether a sealed physical taximeter is required: open question Q4.]

## 5. Cancellations and no-shows

Riders pay **no cancellation fee** for taxi rides. The Driver may cancel a ride for safety reasons, or after waiting [5] minutes at the pickup point without contact with the rider. Repeated cancellations without reason by the Driver may lead to a review under section 12.

## 6. Payments

1. Riders pay by card in the app. **TransPo collects each fare** [as payment agent of the Driver / as merchant of record: open question Q11] and holds it in trust for the persons entitled to it until payout.
2. **TransPo platform fee: 25% of the pre-tax fare** of each completed taxi ride, deducted from the Driver's share. No fee is taken on tips or on taxes.
3. **Pro Taxi's share:** [Pro Taxi's fee or membership dues, if any, and whether it is paid by TransPo out of its 25% or by the Driver: to be agreed between TransPo and Pro Taxi].
4. **Tips** belong entirely to the Driver.
5. **Payouts:** TransPo pays the Driver, through Stripe, [weekly], into the bank account the Driver has linked. Each payout lists for every ride: fare, taxes, regulatory charge, platform fee, tip and net amount.
6. **Refunds and chargebacks:** if a fare is refunded for a reason attributable to the Driver (for example a ride not given or a meter error), the refunded amount may be deducted from later payouts, with the reasons shown. Chargebacks not attributable to the Driver are borne by [TransPo].
7. **Fee changes:** TransPo gives the Driver and Pro Taxi at least **30 days' notice** in the app before changing the platform fee. The Driver may end the contract without penalty before the change applies.

## 7. GST, QST and the regulatory charge

1. Taxi businesses must be registered for GST and QST from their first ride. The Driver remains the **supplier** of the rides they give.
2. The tax treatment is set by TransPo in the admin portal ("GST/QST: who remits to Revenu Québec") and shown to the Driver in the payouts screen and on the monthly GST/QST statement. **Exactly one of the two options below applies at any time:**
   - **☐ Option A: TransPo remits on the Driver's behalf.** TransPo collects the GST and QST on each fare and remits them to Revenu Québec on the Driver's behalf, under the arrangement Revenu Québec allows for taxi transportation system operators. The tax is not paid out to the Driver. TransPo gives the Driver a statement of the amounts remitted for the Driver's own returns.
   - **☐ Option B: paid out to the Driver, who remits it.** The GST and QST collected on each fare are **paid out to the Driver** with the Driver's share. The Driver **remits them to Revenu Québec** in their own returns and indemnifies TransPo and Pro Taxi against any failure to do so.
3. TransPo gives **30 days' notice** before switching between the options for a Driver.
4. The **regulatory charge** per ride (currently $0.90) and the taxes on it are collected and remitted as the law requires and are never part of the Driver's share or of the fee base.
5. Receipts are produced under Revenu Québec's **mandatory billing** rules for the remunerated passenger transportation sector.
6. TransPo's platform fee is a taxable service supplied to [the Driver / Pro Taxi]; GST and QST on the fee are [charged on a monthly invoice / included: open question Q13].

## 8. Records and reports

TransPo keeps the trip, billing and payout records for **6 years after the end of the tax year** and gives Pro Taxi the data it needs for its CTQ and SAAQ reports and registers. Each party gives the others reasonable access to records needed to answer an authority or a complaint.

## 9. Insurance and liability

1. The Driver maintains automobile insurance covering remunerated passenger transportation, with civil liability coverage of at least [$1,000,000 or the amount required by regulation], and provides proof at each renewal. Bodily injury from road accidents is covered by the SAAQ public plan.
2. TransPo maintains general and professional (technology) liability insurance of at least [$ amount] and cyber insurance of at least [$ amount]. Pro Taxi maintains the insurance its authorizations require.
3. Each party is responsible for its own faults. The Driver is responsible for the transport; TransPo for its apps, payments and records; Pro Taxi for its authorizations and registers. No party is liable to another for indirect losses, except for intentional or gross fault.
4. Each party indemnifies the others against claims resulting from its breach of this contract or of the law.

## 10. Confidentiality and personal information

Each party uses riders' and drivers' personal information only to perform this contract and as the Privacy Policy (Quebec) describes. The Driver may not keep, copy or use riders' information outside a ride. Each party notifies the others promptly of any confidentiality incident affecting information exchanged under this contract.

## 11. Brand

The Driver may display the Pro Taxi brand and "powered by TransPo" as Pro Taxi directs. No party may use another's name or logo otherwise without written consent.

## 12. Suspension and review

1. Pro Taxi or TransPo may suspend the Driver **immediately** for a safety risk, an invalid or missing document or insurance, fraud, impaired driving, violence or harassment, or a serious complaint.
2. For any other breach, the Driver receives written notice with the reasons and may answer within [7] days before a decision.
3. The Driver may ask for a review of any suspension or decision at [driver support email]. A suspension decided by Pro Taxi under its authorizations applies on the TransPo platform for Pro Taxi rides.

## 13. Term and termination

1. This contract starts when the Driver accepts it in the app and continues until ended.
2. The Driver may end it at any time by notice in the app or by deleting their account.
3. TransPo or Pro Taxi may end it with [30] days' notice, or immediately for a serious breach.
4. If the agreement between TransPo and Pro Taxi ends, this contract ends on the same date; TransPo notifies the Driver at least [30] days in advance where possible.
5. On termination, amounts owed to the Driver are paid on the next payout date, less any amount owed by the Driver under section 6.6.

## 14. Disputes

The parties first try to settle a dispute by written notice and discussion for 30 days, then by mediation in Gatineau if all agree. Otherwise, the courts of the judicial district of Gatineau have jurisdiction. This contract is governed by the laws of Quebec and the federal laws applicable there.

## 15. General

1. **Order of precedence:** this contract, then the Driver and Courier Terms (Quebec), then the Privacy Policy (Quebec).
2. **Changes:** TransPo notifies amendments in the app at least **30 days** before they apply (except changes required by law) and asks the Driver to accept the new version. Pro Taxi's consent is required for any change to sections 2, 6.3, 8 or 12.
3. **Language:** the parties have required that this contract be drawn up in French; an English version is provided for convenience.
4. **Electronic acceptance:** the Driver's acceptance in the app, recorded with the date, version and language, has the same value as a signature. TransPo and Pro Taxi sign the framework agreement between them separately.
5. **Invalidity:** if a clause is invalid, the rest of the contract remains in force.

**Accepted electronically by the Driver in the driver app.** For TransPo: [name, title]. For Pro Taxi: [name, title].
