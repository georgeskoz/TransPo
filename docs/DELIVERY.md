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

## Flow

1. Sender books with pickup and drop-off instructions, the recipient's name and phone, and the
   proof they want: PIN (hand over), photo (leave at the door), or either.
2. With payments on, the price is held on the sender's card. The recipient then gets a text with
   the tracking link (and the PIN).
3. Live dispatch offers it to the nearest courier with room; couriers cross the Ottawa/Gatineau border freely.
4. Handover. As soon as a courier is on the way, the sender's screen shows the package details and asks
   what is inside and to confirm nothing in it is prohibited (`POST /v1/trips/:id/parcel/confirm`; kept with
   the time and the version of the wording). The courier sees the answer. Without it they are warned,
   not blocked, because the parcel may be with a concierge.
5. Pickup. The courier follows the steps on their screen, takes a photo of the parcel in front of the
   sender and confirms. The sender's app shows "Pickup confirmed" with the time and the photo.
6. Drop-off. The courier compares with the pickup photo, asks for the PIN when the sender chose hand
   delivery, takes a photo (always) and confirms. The sender sees "Drop-off confirmed". Photos are in
   private storage with short-lived links; staff see both on the trip page.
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
