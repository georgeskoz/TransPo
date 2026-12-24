# Package delivery

## Price (parcel tariff v2, set by Georges on 2026-12-09)

| Part | Amount |
|---|---|
| Minimum, covers the first km | $4.50 |
| Each additional km (pro rata) | $1.00 |
| Waiting, size, weight, express, night | no extra charge |
| Demand pricing | up to 2.0x, deliveries only |
| Sales tax | added on top: HST 13% in Ontario, GST 5% + QST 9.975% in Quebec (by pickup) |

Examples before tax and surge: 1 km $4.50, 2 km $5.50, 5 km $8.50, 10 km $13.50.

How it is stored: the `CA` parcel tariff (version 2, day and night rows with the same values) has
base $3.50 + $1.00/km with a $4.50 minimum, which gives exactly the price above. Taxis never surge.

**Demand pricing.** Multiplier = 1 + 0.25 × (ratio − 1.5), in 0.1 steps, capped at 2.0, where
ratio = (parcel requests waiting within 3.5 km + 1) / (free couriers within 3.5 km + 1). The
minimum surges too, so a short trip at 1.5x costs $6.75. Settings: `DEFAULT_SURGE` in
`packages/pricing/src/parcel.ts`, cap in the tariff's `max_surge_multiplier`.

**Size and weight.** The sender picks small, medium or large, and the weight can move it up a size
(≤ 5 kg, ≤ 15 kg, ≤ 30 kg, then "heavy" up to 50 kg). The size does not change the price today. It
decides which vehicles can take it: large and heavy parcels never go to bikes. To charge by size
later, add surcharges to the parcel tariff (see `EXAMPLE_PARCEL_SURCHARGES`) from the Admin Portal.

## Several pickups per run

A courier can carry several customers' parcels and collect more on the way, up to the vehicle's room
(car 6 small boxes, van 10, bike 2; medium counts 2, large 4). Never with a taxi passenger aboard.

- **Who gets a new parcel.** A courier already on a run is offered it when it adds at most 15 minutes of
  driving and pushes no other stop back by more than 30 (`DEFAULT_CONFIG` in `packages/dispatch`).
- **Order of the stops** (`planRun` in `packages/dispatch/src/run.ts`), worked out by the server when a
  parcel is added: the pickup the courier is standing at, then express (collected and dropped off before
  anything else), then the shortest sensible order for the rest. One express parcel per courier at a time.
- **Driver app.** The list of stops in order with each box's code; navigation goes to the next one. At the
  pickup the courier ticks that the code is on every box. At a drop-off with other boxes in the car, they
  tap the code on the box in their hand: a wrong one is refused and the app says whose it is.
- **Customer and recipient.** The ETA counts the stops before theirs, and says how many there are.
  A courier with other stops first is not flagged late.

## Flow

1. The customer sends or receives in four steps: addresses; pickup and drop-off; the package; review.
   - **Pickup and drop-off.** For each end: the exact spot on the map, the kind of place (house, apartment,
     office, hotel, other) with the unit or entry code, who the courier meets and their phone, where
     (outside at the vehicle, at the door), and instructions. The customer's own name and phone are filled
     in at their end. The proof follows from the drop-off: met in person = PIN; left at the door = photo;
     "leave at the door if nobody answers" = either.
   - **Package.** What is inside, size, number of boxes, weight.
   - **Review.** Everything with a link to change it, standard and express with their prices, price details,
     package rules, the "nothing prohibited" declaration, promo code, the card, then Confirm. No tip here:
     it is offered after the delivery. The same delivery ordered twice within minutes asks first.
   Stored in `parcels.pickup_details` / `dropoff_details` (migration 0050). Units, entry codes and phones go
   only to the courier who took the delivery; they can call or text the contact of the stop they are heading to.
   When someone else hands the package over, they get a text with the code to write on it.
2. With payments on, the price is held on the sender's card. The recipient then gets a text with
   the tracking link (and the PIN).
   **Label.** The booking gets a short code (`K7P4`). The customer writes it on every box (`K7P4 1/3`...)
   and ticks that it is done. One delivery holds up to 10 small, 5 medium or 2 large boxes, same price.
   **Time.** Before confirming, the app says the delivery time is not guaranteed (an hour or less, or
   sometimes 6 hours or more after pickup).
3. Live dispatch offers it to the nearest courier with room; couriers cross the Ottawa/Gatineau border freely.
4. Handover. As soon as a courier is on the way, the sender's screen shows the package details and asks
   what is inside and to confirm nothing in it is prohibited, unless that was done at booking (new apps; `POST /v1/trips/:id/parcel/confirm`; kept with
   the time and the version of the wording). The courier sees the answer. Without it they are warned,
   not blocked, because the parcel may be with a concierge.
5. Pickup. The courier follows the steps on their screen, takes a photo of the parcel in front of the
   sender and confirms. The sender's app shows "Pickup confirmed" with the time and the photo.
6. Drop-off. The courier compares with the pickup photo, asks for the PIN when the sender chose hand
   delivery, takes a photo (always) and confirms. The sender sees "Drop-off confirmed". Photos are in
   private storage with short-lived links; staff see both on the trip page.
   A wrong PIN is always refused. With "photo if nobody answers", an empty PIN is accepted (the photo is the
   proof), a half-typed one is not. The PIN is 4 digits; the box code has letters.
   The delivery shows in the driver's Earnings at once, as "Not paid yet" until the card payment goes through.
   `PARCEL_PHOTOS=optional` on the API lets driver apps older than this rule work without photos.
7. Public tracking page `/track/<token>`: status, drop-off, and the courier's position only once
   the parcel is collected. Links stop working 48 hours after the delivery ends.

### The tracking page

The API serves the page itself (`apps/api/src/tracking-page.ts`), so the texted link works with
nothing else deployed: `https://<API_DOMAIN>/track/<token>`.

- French first, with an English button (the choice is remembered on that phone). No sign-in.
- The market's brand at the top (Pro Taxi with "Propulsé par TransPo" in Quebec).
- Status, ETA and a map with the courier's position once the parcel is on its way, the delivered
  confirmation (PIN or doorstep photo, and the time), and a PIN reminder while one is needed.
  Refreshes every 10 seconds until the delivery ends.
- The page carries no data: its script reads `GET /v1/track/<token>`, which hides the pickup
  address, the courier before pickup, and everything 48 hours after the end. The map image comes
  from `/v1/geo/map`, so no maps key reaches the browser.
- Strict Content-Security-Policy (this origin only), `no-store`, `no-referrer`, `noindex`.

The link's base is `PUBLIC_TRACKING_BASE_URL` if set, else `https://<API_DOMAIN>/track`, else
`http://localhost:3000/track` in development. In production the API refuses to start if the base is
not a public https address. The rider app's `/track/<token>` screen still works as a deep link.
