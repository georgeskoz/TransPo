# Spec review (2026-12-07)

What was checked in the original architecture spec, what was changed in this scaffold, and what
still needs a decision or a check with the regulator before launch.

## 1. Fare example

| Trip: 10 km, 4 min wait, daytime, 15% tip, 15% platform fee | Spec | Engine | Status |
|---|---|---|---|
| Gatineau (CTQ meter) | $32.32 | **$32.33** | Off by 1 cent (rounding) |
| Ottawa (By-law 2016-272) | $34.38 | **$34.38** | Matches, *if* Ottawa meter rates exclude HST |

How the Gatineau total is built: meter $27.68 (tax included) → $24.08 before tax + $1.20 GST + $2.40 QST;
then $0.90 redevance + $0.05 GST + $0.09 QST; then a 15% tip on the $24.08 pre-tax fare ($3.61).

Things the spec got wrong around the example:
- **The explanation is backwards.** The spec says Ottawa costs more because of its "higher pre-tax
  meter rate". In fact Gatineau's per-km rate ($2.05) already *includes* 14.975% tax, so its
  pre-tax rate is about $1.78/km against Ottawa's $2.09. Ottawa costs more because HST is added on
  top, not because the meter is dearer.
- **The 15% platform fee isn't part of what the rider pays.** It comes out of the driver's share.
  The engine reports it separately under `driver_payout`.
- **Tip basis is a product decision.** The spec tips on the pre-tax fare. The engine supports
  `fare_pre_tax`, `meter_display` or `total_with_tax`.

## 2. Tax and regulatory facts

Verified:
- CTQ tariffs (in force since 2022-09-12) are **taxes included**: day $4.10 + $2.05/km + $0.77/min,
  night (23:00–04:59) $4.70 + $2.35/km + $0.89/min. The $0.90 redevance is **added on top**, plus tax.
  ([CTQ](https://www.ctq.gouv.qc.ca/permis-et-autorisations-de-transport/transport-remunere-de-personnes-par-automobile/tarifs-de-transport-remunere-de-personnes-par-automobile/))
- GST and QST are charged on the full amount for the ride, **including the redevance**.
  ([Revenu Québec](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/redevance-transport-remunere-de-personnes/))
- **The CTQ meter only applies to rides booked by phone or hailed in the street.** Rides booked in
  an app with the price shown upfront can use the platform's own (dynamic) pricing.
  ([Québec.ca](https://www.quebec.ca/transports/routier-passagers/taxi-trpa/facturation-tarification))
  The schema now has `tariff_profiles.pricing_mode` (`meter` | `upfront`) for this.

Still to confirm with the City of Ottawa, the CTQ or a tax advisor:
- Whether the By-law 2016-272 Schedule B meter rates **already include HST**. If they do, the
  Ottawa example falls to about $30.43. Change one flag (`taxes_included`) on the tariff.
- Ottawa per-trip fees: press reports a **$0.10 accessibility fee on PTC (app) trips**. The spec's
  `ptc_per_trip_fee: 0.12` has no source. The seed uses only the $0.10 fee, and only for PTC trips.
- The **YOW $5.56 pickup fee**. $5.56 is exactly $4.92 + 13%, so it may already include HST. The
  spec adds HST on top.
- CTQ shows the redevance as "$0.90 + taxes ($1.05)". The arithmetic gives $1.03–$1.04.
- **Business model.** Will TransPo dispatch licensed taxicabs (meter, municipal taxi licence) or
  run as an app platform (a PTC licence in Ottawa, répondant authorization in Quebec, upfront
  pricing)? The answer changes driver requirements, pricing and fees.
- Quebec mandatory billing (SEV/MEV) for taxi receipts: confirm the transmission format.
  ([Revenu Québec](https://www.revenuquebec.ca/fr/entreprises/mesures-particulieres/facturation-obligatoire/transport-remunere-de-personnes-facturation-obligatoire/particularites-taxi-facturation-obligatoire/))

## 3. Schema changes

| Spec | Problem | Fix |
|---|---|---|
| `can_drive_taxi GENERATED ALWAYS AS (driver_class = 'taxi_and_delivery')` + CHECK | Valid SQL, but anyone who *applies* as a taxi driver can switch to taxi mode before any document is verified (tested). | `taxi_approved` is set only by the verification flow. CHECKs: no taxi mode without approval, no approval for delivery-only, no online mode unless the account is approved, no taxi on bikes. |
| `tax_rules` / `onboarding_schema` columns on `jurisdictions` | Not versioned, so a trip can't prove which rules priced it. | Versioned `tax_profiles` and `onboarding_schemas` tables. Trips store `tax_profile_id`. |
| `NUMERIC(…,2)` dollars | Rounding drift between app, server and receipts. | Integer cents everywhere. |
| `UNIQUE (driver_id, jurisdiction_id, permit_type)` | Can't keep history when a permit is renewed. | Partial unique index on current rows only. |
| Parcel data in `trips.parcel_details` JSON with plaintext OTP | No batching, and OTP leaks. | `parcels` table, `otp_hash`. |
| `boundary NOT NULL` on every level | A country row needs no polygon. | Required for province and municipality only. A `resolve_jurisdiction_chain()` SQL function returns municipality → province → country. |
| No time zone or tariff time windows | Can't decide day or night. | `timezone`, `window_start` and `window_end`. |
| `meter_telemetry` | No server timestamp, signature or GPS accuracy, so it can't detect tampering. | Fields added. |
| — | No receipts table. | `receipts` with sequential numbers and a transmission reference. |
| `saaq_4c` permit example | The 4C class was abolished by the 2020 law. | Field renamed to SAAQ driver authorization. |

## 4. Dispatch code bugs

- `request.jurisdiction_code not in d["permits"]`: permits are stored as a JSON string, so this is a
  **substring match** (`"CA-ON" in '["CA-ON-OTTAWA"]'` is true). Permits are now an exact-match
  set of `JURISDICTION:service` values, and the request lists the permits it needs.
- `h3.grid_ring_unsafe` fails near pentagons. The code now falls back to a disk difference.
- The comments say both k = 0..4 and k = 5. Set to k = 5 (about 4 km at resolution 8).
- The sequential 15-second offers held the HTTP request open. The logic now sits behind
  interfaces, ready to run as a per-trip job.
- The lock was released by key without checking who owned it. Unlock is now compare-and-delete.
- Batching made one routing call per insertion pair (O(n²) API calls). It now makes **one matrix
  call** per candidate.
- Capacity counted parcels, not size. It now counts size units (S = 1, M = 2, L = 4).
- Nothing protected customers already on the route. A batch is now refused if it delays any
  existing stop by more than 10 minutes.
- The cost compared "detour" against "pickup ETA" as if they were the same thing. It now blends
  detour time with the new parcel's own pickup wait.
- The parcel function in the pasted spec was cut off mid-line.

## 5. Onboarding forms

- Labels are now bilingual (fr/en). French is the default for Quebec.
- Added `permit: true` so the API knows which documents an admin must verify before taxi is unlocked.
- Added `grants_permits`, which links onboarding to dispatch eligibility.
- The Ottawa field "taxicab licence (or PTC affiliation)" mixes two licensing regimes. It depends
  on the business-model decision above.
- Delivery-only: the tax number becomes mandatory once earnings pass $30,000 over four quarters.
  The app should prompt the courier when they reach it.
- **To confirm:** in Quebec, the SAAQ may run the background check itself as part of driver
  authorization. If so, drop the police-check upload for QC.
