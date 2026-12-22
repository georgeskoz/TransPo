# Daily vehicle inspection (Pro Taxi)

Asked for by Mr. Kozah on 2026-12-13. Before taking taxi rides, a driver ticks a checklist for the car on file
and certifies a statement. Without a valid certification the driver cannot switch to taxi mode.

**The wording is Mr. Kozah's (translated to French). It has not been reviewed by a lawyer or by Pro Taxi, and
nothing in the code claims that it satisfies section 55 of the Act or any other rule.** Have it checked
before launch; any change to the text or items must bump `INSPECTION_TEXT_VERSION`.

## Rule

- Per market, in the portal (Paramètres › Inspection quotidienne des véhicules): `required` and `valid_hours`
  (`market_settings.inspection`, migration 0021). Quebec (Pro Taxi): required, 24 hours. Elsewhere: off.
- A certification is valid **24 hours from the moment it is signed** (rolling, not "until midnight").
- It must be for the car currently on file (`drivers.current_vehicle_id`); a new car needs a new inspection.
- Taxi only: parcel mode is never blocked.
- A defect report blocks taxi until the driver certifies again without defects. Staff see it in the portal.
- A driver can sign online or offline, but not during a taxi ride (`finish_ride_first`). A defect signed while online
  ends taxi mode at once.
- The driver app does not open the inspection by itself: GO (or switching to taxi) opens it when it is due, and
  signing it goes online.
- If a certification runs out during a shift, a job every 5 minutes moves the driver out of taxi mode
  (taxi → offline, both → parcel) once no taxi trip is under way. Dispatch stops offering taxi trips at once.

## Checklist

Brake fluid level, hand brake, headlights and lights, tires and tire valves, windshield wipers and washer fluid,
horn, rear view mirrors, dome light for taxi; battery charge state only for electric cars (`engine_type =
electric`); ramp, platform lift and anchorages only for adapted cars (`category` adapted or accessible).
Items that don't apply are stored as `na` and listed as "not applicable" in the signed text.

## Records

`vehicle_inspections`: driver, car, name and plate as signed, operator, items, result, the exact text, text
version, language, date in Gatineau, signed at, valid until. A trigger refuses any update and any delete
younger than 6 years (same retention as accounts). Staff follow-up of defects is in
`vehicle_inspection_reviews`, so the signed record never changes.

## Where

- Code: `packages/onboarding/src/inspection.ts` (items and text), `apps/api/src/inspections.ts` (API),
  driver app `app/inspection.tsx`, portal `/inspections` and the driver page's Inspection tab.
- Not added to the CTQ / accounting exports yet.
