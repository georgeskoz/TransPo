/**
 * A pretend API server for demo mode. The portal's real client sends its requests here instead of
 * the network, so every page works the same way it will against the real server. Changes (approve a
 * driver, edit a fee, refund) last until the page is reloaded.
 */
import type { AdminTripReport, AdminDriverProfile, AdminOperators, OperatorSettings, AdminTripPayments, OpsReport, PlatformFeeReport, QuebecBillingStatus, QuebecReport, QuebecReportKind, Receipt } from "@transpo/client";
import { DEMO_RATING_REASONS, type RatedSide, type RatingReason } from "@transpo/client";
import { DEMO_STRIPE_ACCOUNTS, accountingRoute } from "./accounting";
import { inspectionRoute } from "./inspections";
import { changes, drivers, markets, permitPicture, permits, riders, STAFF_NAME, tariffs, trips, vehicles, type DemoTrip } from "./data";

type Json = Record<string, unknown>;

/** Operators added in demo mode (Pro Taxi first), and where each runs taxis and deliveries. */
const DEMO_OPERATORS: OperatorSettings[] = [];
function demoOperators(): AdminOperators {
  for (const mk of markets) for (const o of [mk.operator, mk.parcel_operator]) if (o && !DEMO_OPERATORS.some((x) => x.code === o.code)) DEMO_OPERATORS.push(o);
  return {
    operators: DEMO_OPERATORS.map((o) => ({
      ...o, services: o.services ?? ["taxi", "parcel"],
      markets: markets.filter((mk) => mk.operator?.code === o.code || mk.parcel_operator?.code === o.code)
        .map((mk) => ({ market: mk.market, name: mk.jurisdiction_name, taxi: mk.operator?.code === o.code, parcel: mk.parcel_operator?.code === o.code })),
    })),
    markets: markets.map((mk) => ({ market: mk.market, name: mk.jurisdiction_name, taxi: mk.operator?.code ?? null, parcel: mk.parcel_operator?.code ?? null })),
  };
}
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, error: string, extra: Json = {}) => ok({ error, ...extra }, status);
const later = () => new Promise((r) => setTimeout(r, 120 + Math.random() * 180));

/** Reasons under 5 stars, as edited in the demo. */
const demoReasons: Record<RatedSide, RatingReason[]> = { ...DEMO_RATING_REASONS };
const someReasons = (side: RatedSide, ...at: number[]) => at.flatMap((i) => (demoReasons[side][i] ? [{ fr: demoReasons[side][i]!.fr, en: demoReasons[side][i]!.en }] : []));
/** Driver photos added in demo mode. */
const demoPhotos = new Map<string, string | null>();
/** Ride reports, from the latest finished trips. */
let reportList: AdminTripReport[] | undefined;
function demoReports(): AdminTripReport[] {
  const samples = [
    { reported_by: "rider" as const, category: "behaviour" as const, status: "open" as const, message: "Le chauffeur parlait au téléphone pendant toute la course.", staff_note: null },
    { reported_by: "driver" as const, category: "damage" as const, status: "open" as const, message: "Café renversé sur la banquette arrière.", staff_note: null },
    { reported_by: "rider" as const, category: "lost_item" as const, status: "in_review" as const, message: "J’ai oublié un parapluie noir.", staff_note: "Chauffeur appelé, il vérifie." },
    { reported_by: "rider" as const, category: "fare" as const, status: "resolved" as const, message: null, staff_note: "Compteur vérifié, prix exact." },
  ];
  reportList ??= trips.filter((t) => t.status === "completed" && t.driver_id).slice(0, samples.length).map((t, i) => {
    const d = drivers.find((x) => x.id === t.driver_id);
    const s = samples[i]!;
    return {
      id: `report-${i + 1}`, trip_id: t.id, ...s, handled_at: s.staff_note ? t.completed_at : null, handled_by_name: s.staff_note ? STAFF_NAME : null, created_at: t.completed_at ?? t.requested_at,
      service_type: t.service_type, trip_status: t.status, requested_at: t.requested_at, pickup_address: t.pickup_address, dropoff_address: t.dropoff_address,
      driver_id: t.driver_id, driver_number: d?.fleet_number ?? null, driver_name: t.driver_name, driver_phone: d?.phone ?? null,
      rider_id: t.rider_id, rider_name: t.rider_name, rider_phone: riders.find((x) => x.id === t.rider_id)?.phone ?? null,
    };
  });
  return reportList;
}

let staffEmail = "demo@transpo.site";
/** Accounts disabled in this demo session (user id -> when). */
const disabledUsers = new Map<string, string>();
/** Staff notes typed in the demo, per driver (newest first). */
const demoNotes = new Map<string, { id: string; kind: "note"; detail: Record<string, never>; note: string; created_at: string; staff_user_id: string; staff_name: string }[]>();
type DemoRole = "super_admin" | "admin" | "finance" | "dispatcher" | "reviewer";
const DEMO_ROLES: DemoRole[] = ["super_admin", "admin", "finance", "dispatcher", "reviewer"];
const staffList = [
  { user_id: "demo-staff", username: "demo" as string | null, email: "" as string | null, full_name: null as string | null, staff_role: "super_admin" as DemoRole, created_at: "2026-11-01T14:00:00.000Z", disabled_at: null, last_seen_at: new Date().toISOString(), has_password: true, must_change_password: false, locked: false },
  { user_id: "staff-2", username: "repartition" as string | null, email: "repartition@protaxi.example" as string | null, full_name: "Répartition Pro Taxi", staff_role: "reviewer" as DemoRole, created_at: "2026-11-20T14:00:00.000Z", disabled_at: null, last_seen_at: new Date(Date.now() - 2 * 3600_000).toISOString(), has_password: true, must_change_password: false, locked: false },
];
/** A demo temporary password, same shape as the server's (16 characters in groups of 4). */
const demoTempPassword = () => Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 6).padEnd(4, "x")).join("-");
const session = () => ({
  access_token: "demo", refresh_token: "demo", role: "admin", expires_in: 30 * 86_400,
  user: { id: "demo-staff", phone: null, email: staffEmail.includes("@") ? staffEmail : null, full_name: null, locale: "fr-CA", staff_role: "super_admin", username: staffEmail.includes("@") ? null : staffEmail, must_change_password: false, driver_id: null },
});

/* ---------------------------------------------------------------- Ratings (same rules as the API: last 50, low < 4.0 with 5+) */
const LOW_STARS = [2, 4, 3, 5, 3, 2, 4];
/** Stars riders gave one driver's finished trips (driver no. 6 is the low one, to show the flag). */
function driverRated(d: (typeof drivers)[number]) {
  const n = drivers.indexOf(d);
  return trips.filter((t) => t.driver_id === d.id && t.status === "completed")
    .map((t, i) => ({ t, stars: n === 6 ? LOW_STARS[i % 7]! : [5, 5, 4, 5, 3, 5, 4][(i + n) % 7]! }));
}
function ratingOf(stars: number[]) {
  const w = stars.slice(0, 50);
  const average = w.length ? Math.round((w.reduce((a, b) => a + b, 0) / w.length) * 100) / 100 : null;
  return { average, count: stars.length, low: average != null && stars.length >= 5 && average < 4 };
}
const driverRating = (d: (typeof drivers)[number]) => ratingOf(driverRated(d).map((r) => r.stars));
/** Stars drivers gave a customer (rider no. 4 is the low one; every fifth is still "new"). */
function riderRating(i: number) {
  if (i === 4) return ratingOf([3, 2, 4, 3, 5, 2, 4, 3, 4]);
  if (i % 5 === 1) return ratingOf([5, 4]);
  return ratingOf(Array.from({ length: 5 + i }, (_, k) => ((k + i) % 6 === 0 ? 4 : 5)));
}

/** Drivers online and open trips. Free drivers wander slowly around a home spot; busy ones sit near their trip. */
function live() {
  const now = Date.now();
  const open = trips.filter((t) => ["requested", "matched", "arrived", "in_progress", "picked_up"].includes(t.status));
  const busyAt = new Map(open.filter((t) => t.driver_id).map((t) => [t.driver_id!, t]));
  const homes: [number, number][] = [[45.4765, -75.7013], [45.4470, -75.7330], [45.4882, -75.6491], [45.4300, -75.7090], [45.4600, -75.7600], [45.4950, -75.7350], [45.4255, -75.6920]];
  const online = drivers.filter((d) => (d.online || busyAt.has(d.id)) && d.status === "approved" && !disabledUsers.has(d.id));
  return {
    at: new Date(now).toISOString(),
    drivers: online.map((d, i) => {
      const trip = busyAt.get(d.id);
      const phase = now / 90_000 + i * 1.7;
      const [lat, lng] = trip
        ? trip.status === "in_progress" || trip.status === "picked_up"
          ? [trip.pickup.lat + (trip.dropoff.lat - trip.pickup.lat) * 0.4, trip.pickup.lng + (trip.dropoff.lng - trip.pickup.lng) * 0.4]
          : [trip.pickup.lat + 0.002, trip.pickup.lng - 0.002]
        : [homes[i % homes.length]![0] + Math.sin(phase) * 0.006, homes[i % homes.length]![1] + Math.cos(phase) * 0.009];
      const stale = i === online.length - 1;
      return {
        id: d.id, full_name: d.full_name, phone: d.phone, mode: d.active_mode as "taxi" | "parcel" | "both", vehicle_type: d.vehicle_type,
        lat, lng, seen_at: new Date(now - (stale ? 6 * 60_000 : 3_000 + i * 700)).toISOString(), stale, busy: Boolean(trip),
      };
    }),
    trips: open.map((t) => ({
      id: t.id, service_type: t.service_type, status: t.status, requested_at: t.requested_at, scheduled_for: t.scheduled_for,
      driver_id: t.driver_id, driver_name: t.driver_name, rider_name: t.rider_name, pickup_address: t.pickup_address, dropoff_address: t.dropoff_address, pickup: t.pickup, dropoff: t.dropoff,
    })),
  };
}

/** Weekly payouts from the demo trips: one driver hasn't finished payout setup (held), one transfer failed. */
/** Booked rides in the demo: a couple of sample bookings, kept in memory. */
const DEMO_SCHEDULED: Json[] = (() => {
  const at = (h: number) => new Date(Math.ceil((Date.now() + h * 3600_000) / 900_000) * 900_000).toISOString();
  const row = (id: string, h: number, rider: string, from: string, to: string, extra: Json = {}) => ({
    id, status: "requested", scheduled_for: at(h), dispatch_at: at(h - 1), dispatched_at: null, reminded_at: null, requested_at: new Date().toISOString(),
    passengers: null, pickup_address: from, dropoff_address: to, total_cents: 6200, rider_id: `r-${id}`, rider_name: rider, rider_phone: "+18195550100",
    driver_id: null, driver_name: null, preassigned_driver_id: null, preassigned_driver_name: null, booked_by_name: null, market: "CA-QC", ...extra,
  });
  return [
    row("sch-1", 14, "Marie Tremblay", "410 boul. Greber, Gatineau", "Aéroport d’Ottawa (YOW)"),
    row("sch-2", 30, "Paul Gagnon", "Place du Portage, Gatineau", "Gare de Gatineau", { passengers: 6, booked_by_name: STAFF_NAME }),
  ];
})();

/** Business accounts (sample: one hotel with one booker and two invoiced rides this month). */
const DEMO_BUSINESS: Json[] = [{
  id: "biz-1", name: "Hôtel Démo Gatineau", billing_email: "comptes@hotel-demo.invalid", billing_address: "25 rue Laurier, Gatineau", gst_number: null, qst_number: null,
  monthly_limit_cents: 300000, require_reference: true, active: true, notes: null, created_at: new Date().toISOString(), members: 1, month_spent_cents: 5430,
}];
/** Promo codes (sample: a welcome code used a few times). */
const DEMO_PROMOS: Json[] = [{
  id: "promo-1", code: "BIENVENUE", description: "10 % sur la première course", kind: "percent", value: 10, max_discount_cents: 1000, service_type: "taxi",
  starts_at: null, ends_at: null, max_uses: 500, per_rider_limit: 1, active: true, created_at: new Date().toISOString(), uses: 12, given_cents: 2875,
}];
const DEMO_BATCHES: (Json & { codes: string[] })[] = [];
const demoCode = (prefix = "") => {
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const r = Array.from({ length: 8 }, () => abc[Math.floor(Math.random() * abc.length)]).join("");
  return prefix ? `${prefix}-${r}` : r;
};
function promosRoute(method: string, p: string, body: Json): Response | null {
  if (p === "/v1/admin/promo-batches" && method === "POST") {
    const prefix = String(body.prefix ?? "").toUpperCase();
    const codes = new Set<string>();
    while (codes.size < Number(body.count)) codes.add(demoCode(prefix));
    const b = { max_discount_cents: null, service_type: null, starts_at: null, ends_at: null, max_uses: 1, per_rider_limit: 1, description: null, ...body,
      prefix: prefix || null, id: `batch-${Date.now()}`, size: codes.size, created_at: new Date().toISOString(), active: true, used_codes: 0, given_cents: 0, codes: [...codes] };
    DEMO_BATCHES.unshift(b); return ok({ batch: { id: b.id, name: body.name }, codes: b.codes });
  }
  const bm = /^\/v1\/admin\/promo-batches\/([^/]+)(\/codes)?$/.exec(p);
  if (bm) {
    const b = DEMO_BATCHES.find((x) => x.id === bm[1]);
    if (!b) return fail(404, "promo_batch_not_found");
    if (!bm[2]) { Object.assign(b, body); return ok({ id: b.id, updated: b.size }); }
    const disc = b.kind === "percent" ? `${b.value}%` : `$${(Number(b.value) / 100).toFixed(2)}`;
    const svc = b.service_type === "taxi" ? "taxi" : b.service_type === "parcel" ? "delivery" : "taxi+delivery";
    const csv = ["code,discount,max_discount,service,ends,used,active", ...b.codes.map((c) => `${c},${disc},,${svc},,no,${b.active ? "yes" : "no"}`)].join("\n") + "\n";
    return new Response(csv, { status: 200, headers: { "content-type": "text/csv; charset=utf-8" } });
  }
  if (p === "/v1/admin/promos") {
    if (method === "POST") {
      const code = String(body.code ?? "").trim().toUpperCase() || demoCode();
      if (!body.code) body = { max_uses: 1, ...body };
      if (DEMO_PROMOS.some((x) => x.code === code)) return fail(409, "promo_code_taken");
      const a = { max_discount_cents: null, service_type: null, starts_at: null, ends_at: null, max_uses: null, per_rider_limit: 1, active: true, description: null, ...body, code, id: `promo-${Date.now()}`, created_at: new Date().toISOString(), uses: 0, given_cents: 0 };
      DEMO_PROMOS.unshift(a); return ok(a);
    }
    return ok({ promos: DEMO_PROMOS, batches: DEMO_BATCHES.map(({ codes: _c, ...b }) => b) });
  }
  const m = /^\/v1\/admin\/promos\/([^/]+)$/.exec(p);
  if (!m) return null;
  const a = DEMO_PROMOS.find((x) => x.id === m[1]);
  if (!a) return fail(404, "promo_not_found");
  Object.assign(a, body); return ok(a);
}

function businessRoute(method: string, p: string, q: URLSearchParams, body: Json): Response | null {
  if (p === "/v1/admin/business-accounts") {
    if (method === "POST") { const a = { ...body, id: `biz-${Date.now()}`, active: true, members: 0, month_spent_cents: 0, require_reference: !!body.require_reference, created_at: new Date().toISOString() }; DEMO_BUSINESS.push(a); return ok(a); }
    return ok({ accounts: DEMO_BUSINESS });
  }
  const m = /^\/v1\/admin\/business-accounts\/([^/]+)(?:\/(members|invoice))?/.exec(p);
  if (!m) return null;
  const a = DEMO_BUSINESS.find((x) => x.id === m[1]);
  if (!a) return fail(404, "business_account_not_found");
  if (m[2] === "invoice") {
    const now = new Date().toISOString();
    const lines = q.get("month") === now.slice(0, 7) ? [
      { trip_id: "trip-1", completed_at: now, reference: "Chambre 204", passenger: "M. Tremblay", booked_by: "Réception", pickup_address: "25 rue Laurier", dropoff_address: "Aéroport d’Ottawa", service_type: "taxi", fare_cents: 3800, fees_cents: 90, gst_cents: 195, qst_cents: 388, hst_cents: 0, total_cents: 4473 },
      { trip_id: "trip-2", completed_at: now, reference: "Chambre 118", passenger: "Mme Roy", booked_by: "Réception", pickup_address: "25 rue Laurier", dropoff_address: "Casino du Lac-Leamy", service_type: "taxi", fare_cents: 790, fees_cents: 90, gst_cents: 44, qst_cents: 88, hst_cents: 0, total_cents: 1012 },
    ] : [];
    const sum = (k: string) => lines.reduce((s, l) => s + Number((l as Json)[k]), 0);
    return ok({ account: a, month: q.get("month"), lines, totals: { rides: lines.length, fare_cents: sum("fare_cents"), fees_cents: sum("fees_cents"), gst_cents: sum("gst_cents"), qst_cents: sum("qst_cents"), hst_cents: 0, total_cents: sum("total_cents"), driver_share_cents: Math.round(sum("fare_cents") * 0.75) } });
  }
  if (m[2] === "members") return method === "DELETE" ? ok({}) : ok({ user_id: "demo-member", full_name: "Réception" });
  if (method === "PATCH") { Object.assign(a, body); return ok(a); }
  return ok({ ...a, members_list: [{ user_id: "demo-member", full_name: "Réception", phone: "+18195550100", email: null, created_at: a.created_at }] });
}

function scheduledRoute(method: string, p: string, body: Json): Response {
  const m = /^\/v1\/admin\/scheduled(?:\/([^/]+))?(?:\/(preassign|dispatch-now))?$/.exec(p);
  if (!m) return fail(404, "not_found");
  if (method === "GET") return ok({ trips: DEMO_SCHEDULED });
  if (method === "POST" && !m[1]) {
    const r = { ...DEMO_SCHEDULED[0], id: `sch-${Date.now()}`, scheduled_for: body.scheduled_for, rider_name: "Client démo", rider_phone: body.rider_phone, pickup_address: body.pickup_address ?? null, dropoff_address: body.dropoff_address ?? null, passengers: body.passengers ?? null, booked_by_name: STAFF_NAME };
    DEMO_SCHEDULED.push(r);
    DEMO_SCHEDULED.sort((a, b) => String(a.scheduled_for).localeCompare(String(b.scheduled_for)));
    return ok(r);
  }
  const t = DEMO_SCHEDULED.find((x) => x.id === m[1]);
  if (!t) return fail(404, "trip_not_found");
  if (method === "PATCH") { t.scheduled_for = body.scheduled_for; return ok({ trip_id: t.id, scheduled_for: t.scheduled_for }); }
  if (m[2] === "preassign") { t.preassigned_driver_id = body.driver_id ?? null; t.preassigned_driver_name = body.driver_id ? "Chauffeur démo" : null; return ok({ trip_id: t.id, preassigned_driver_id: t.preassigned_driver_id }); }
  if (m[2] === "dispatch-now") { t.dispatched_at = new Date().toISOString(); return ok({ trip_id: t.id, result: "dispatching", status: "requested", driver_id: null }); }
  return fail(404, "not_found");
}

/** Manual dispatch in the demo: same rules as the API, on the sample drivers. */
const OPEN_STATUSES = ["requested", "matched", "arrived"];
function dispatchRoute(method: string, tripId: string, what: string, body: Json): Response {
  const t = trips.find((x) => x.id === tripId);
  if (!t) return fail(404, "trip_not_found");
  const busyIds = new Set(trips.filter((x) => ["matched", "arrived", "in_progress", "picked_up"].includes(x.status) && x.id !== t.id).map((x) => x.driver_id));
  const blocked = (d: (typeof drivers)[number]) => {
    const taxi = t.service_type === "taxi";
    if (d.status !== "approved" || disabledUsers.has(d.id) || !(taxi ? ["taxi", "both"] : ["parcel", "both"]).includes(d.active_mode) || (taxi && !d.taxi_approved)) return "driver_not_available" as const;
    if (busyIds.has(d.id)) return "driver_busy" as const;
    if (taxi && d.market !== t.market) return "driver_no_permit" as const;
    return null;
  };
  if (what === "candidates") {
    const at = new Map(live().drivers.map((d) => [d.id, d]));
    const list = drivers.filter((d) => at.has(d.id) && d.id !== t.driver_id).map((d) => {
      const p = at.get(d.id)!;
      const distance_m = Math.round(Math.hypot((p.lat - t.pickup.lat) * 111_000, (p.lng - t.pickup.lng) * 78_500));
      return { id: d.id, full_name: d.full_name, phone: d.phone, mode: d.active_mode, vehicle_type: d.vehicle_type, distance_m, blocked: blocked(d) };
    });
    list.sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || a.distance_m - b.distance_m);
    return ok({ trip_id: t.id, drivers: list });
  }
  if (method !== "POST") return fail(404, "not_found");
  if (!OPEN_STATUSES.includes(t.status)) return fail(409, "trip_not_dispatchable", { status: t.status });
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null;
  const by = staffEmail;
  const from = t.driver_name;
  if (what === "assign") {
    const d = drivers.find((x) => x.id === body.driver_id);
    if (!d) return fail(404, "driver_not_found");
    const why = blocked(d);
    if (why) return fail(409, why);
    Object.assign(t, { status: "matched", driver_id: d.id, driver_name: d.full_name, driver_phone: d.phone, vehicle: d.vehicle ?? null });
    t.staff_actions.push({ action: "assign", reason, created_at: new Date().toISOString(), staff_name: by, from_driver_name: from, to_driver_name: d.full_name });
  } else if (what === "redispatch") {
    Object.assign(t, { status: "requested", driver_id: null, driver_name: null, driver_phone: null, vehicle: null });
    t.staff_actions.push({ action: "redispatch", reason, created_at: new Date().toISOString(), staff_name: by, from_driver_name: from, to_driver_name: null });
  } else if (what === "cancel") {
    if (!reason) return fail(400, "reason_required");
    Object.assign(t, { status: "cancelled", cancelled_at: new Date().toISOString(), payment_status: "cancelled" });
    t.staff_actions.push({ action: "cancel", reason, created_at: new Date().toISOString(), staff_name: by, from_driver_name: from, to_driver_name: null });
  } else return fail(404, "not_found");
  return ok({ trip_id: t.id, status: t.status, driver_id: t.driver_id });
}

let payoutRetried = false;
function payoutsReport(from: string, to: string) {
  const NOT_READY = drivers[7]!.id, FAILS = payoutRetried ? undefined : trips.find((t) => t.status === "completed" && t.charged_cents && t.driver_id === drivers[2]!.id)?.id;
  const by = new Map<string, { stripe_account: "taxi" | "parcel"; driver_id: string; full_name: string | null; phone: string | null; trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number; reversed_cents: number; sent_cents: number; held_cents: number; failed_cents: number; payouts_ready: boolean; requirements_due: string[] }>();
  const failed: { id: string; trip_id: string; driver_id: string; full_name: string | null; amount_cents: number; created_at: string; kind: "fare" | "tip" }[] = [];
  for (const t of trips) {
    if (t.status !== "completed" || !t.charged_cents || !t.driver_id || !t.completed_at) continue;
    const d = drivers.find((x) => x.id === t.driver_id)!;
    const ready = d.id !== NOT_READY;
    // One row per driver and Stripe account (rides and deliveries are paid from separate accounts in the demo).
    const key = `${d.id}:${t.service_type}`;
    const r = by.get(key) ?? { stripe_account: t.service_type, driver_id: d.id, full_name: d.full_name, phone: d.phone, trips: 0, earned_cents: 0, tips_cents: 0, tax_cents: 0, fee_cents: 0, reversed_cents: 0, sent_cents: 0, held_cents: 0, failed_cents: 0, payouts_ready: ready, requirements_due: ready ? [] : ["external_account"] };
    const earned = t.charged_cents - t.fee_cents + t.tip_cents;
    const reversed = Math.round((t.refunded_cents / t.charged_cents) * (t.charged_cents - t.fee_cents));
    const net = earned - reversed;
    if (t.id === FAILS) failed.push({ id: `tr-${t.id}`, trip_id: t.id, driver_id: d.id, full_name: d.full_name, amount_cents: net, created_at: t.completed_at, kind: "fare" });
    const day = localDay(t.completed_at);
    if (day < from || day >= to) continue;
    r.trips++; r.earned_cents += earned; r.tips_cents += t.tip_cents; r.fee_cents += t.fee_cents; r.reversed_cents += reversed;
    r.tax_cents += Math.round(t.charged_cents - t.charged_cents / 1.14975);
    if (t.id === FAILS) r.failed_cents += net; else if (ready) r.sent_cents += net; else r.held_cents += net;
    by.set(key, r);
  }
  const rows = [...by.values()].sort((a, b) => b.earned_cents - a.earned_cents);
  const keys = ["trips", "earned_cents", "tips_cents", "tax_cents", "fee_cents", "reversed_cents", "sent_cents", "held_cents", "failed_cents"] as const;
  const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((s, r) => s + r[k], 0)])) as Record<(typeof keys)[number], number>;
  return { from, to, drivers: rows, totals, failed, accounts: DEMO_STRIPE_ACCOUNTS.map(({ key, label, services }) => ({ key, label, services })) };
}

function localDay(s: string) {
  const d = new Date(s);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function inPeriod(s: string | null, period: string) {
  if (!s) return false;
  const day = localDay(s);
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  if (q) { const m = Number(day.slice(5, 7)); return day.startsWith(q[1]!) && Math.ceil(m / 3) === Number(q[2]); }
  return day.startsWith(period);
}
const row = ({ market: _m, fee_cents: _f, tip_cents: _t, pickup: _p, dropoff: _d, vehicle: _v, parcel: _pa, meter: _me, distance_m: _di, wait_seconds: _w, receipt_number: _r, trail: _tr, ...r }: DemoTrip) => r;

function searchTrips(q: URLSearchParams) {
  const text = (q.get("q") ?? "").toLowerCase().replace(/[\s()-]/g, "");
  const status = q.get("status");
  return trips.filter((t) => {
    if (status === "active" && !["requested", "matched", "arrived", "in_progress", "picked_up"].includes(t.status)) return false;
    if (status && status !== "active" && t.status !== status) return false;
    if (q.get("service_type") && t.service_type !== q.get("service_type")) return false;
    if (q.get("disputed") && !t.disputed) return false;
    if (q.get("refunded") && !t.refunded_cents) return false;
    if (q.get("rider_id") && t.rider_id !== q.get("rider_id")) return false;
    if (q.get("driver_id") && t.driver_id !== q.get("driver_id")) return false;
    if (q.get("from") && localDay(t.requested_at) < q.get("from")!) return false;
    if (q.get("to") && localDay(t.requested_at) > q.get("to")!) return false;
    if (text) {
      const hay = [t.id, t.rider_name, t.rider_phone, t.driver_name, t.driver_phone, t.pickup_address, t.dropoff_address].join(" ").toLowerCase().replace(/[\s()-]/g, "");
      if (!hay.includes(text)) return false;
    }
    return true;
  });
}

function payments(t: DemoTrip): AdminTripPayments {
  if (t.status === "cancelled" || t.status === "requested") return { payments: [], transfers: [], refunds: [] };
  const done = t.status === "completed";
  const held = Math.round(Math.max(t.estimate_cents * 1.25, t.estimate_cents + 1000));
  const fare = t.charged_cents ?? 0;
  const p: AdminTripPayments = {
    payments: [{ kind: "fare", status: done ? "captured" : "authorized", authorized_cents: held, captured_cents: fare, refunded_cents: t.refunded_cents, failure_code: null, disputed: t.disputed }],
    transfers: done ? [{ kind: "fare", status: "sent", amount_cents: fare - t.fee_cents, reversed_cents: 0, breakdown: { platform_fee_cents: t.fee_cents } }] : [],
    refunds: t.refunded_cents ? [{ id: `${t.id}-r1`, amount_cents: t.refunded_cents, reversal_cents: 0, reason: "Détour signalé par le client", status: "succeeded", created_at: t.completed_at! }] : [],
  };
  if (t.tip_cents) {
    p.payments.push({ kind: "tip", status: "captured", authorized_cents: t.tip_cents, captured_cents: t.tip_cents, refunded_cents: 0, failure_code: null, disputed: false });
    p.transfers.push({ kind: "tip", status: "sent", amount_cents: t.tip_cents, reversed_cents: 0, breakdown: {} });
  }
  return p;
}

function receipt(t: DemoTrip): Receipt | null {
  if (t.status !== "completed" || !t.charged_cents) return null;
  const qc = t.market === "CA-QC";
  const op = markets[0]!.operator!;
  const lines = t.service_type === "taxi" && qc
    ? [{ code: "FARE", label: "Course", amount_cents: t.charged_cents }]
    : [
      { code: "FARE", label: "Course", amount_cents: Math.round(t.charged_cents) },
      ...(qc ? [{ code: "GST", label: "TPS 5 %", amount_cents: Math.round(t.charged_cents * 0.05) }, { code: "QST", label: "TVQ 9,975 %", amount_cents: Math.round(t.charged_cents * 0.09975) }]
        : [{ code: "HST", label: "TVH 13 %", amount_cents: Math.round(t.charged_cents * 0.13) }]),
    ];
  if (t.tip_cents) lines.push({ code: "TIP", label: "Pourboire", amount_cents: t.tip_cents });
  const total = lines.reduce((s, l) => s + l.amount_cents, 0);
  return {
    receipt_number: t.receipt_number!, issued_at: t.completed_at!, trip_id: t.id, service_type: t.service_type,
    brand: qc ? { name: "Pro Taxi", logo_url: null, color: "#F5B800", powered_by_fr: "Propulsé par TransPo", powered_by_en: "Powered by TransPo" } : undefined,
    operator: qc ? { name: op.legal_name, ctq_number: op.ctq_number, neq: op.neq } : null,
    pickup_address: t.pickup_address, dropoff_address: t.dropoff_address, completed_at: t.completed_at,
    lines, total_cents: total, estimate_total_cents: t.estimate_cents,
    fare_basis: t.service_type === "taxi" ? "meter" : "upfront", meter: t.meter ? { distance_m: t.meter.distance_m, wait_seconds: t.meter.wait_seconds } : null,
    supplier: { name: t.driver_name, gst_hst_number: null, qst_number: null }, platform: { name: "TransPo", gst_hst_number: null, qst_number: null },
    tip_after_trip_cents: t.tip_cents,
    refunds: t.refunded_cents ? [{ amount_cents: t.refunded_cents, reason: "Détour signalé par le client", status: "succeeded", created_at: t.completed_at! }] : [],
    net_paid_cents: total - t.refunded_cents,
  };
}

function feeReport(period: string): PlatformFeeReport {
  const groups = new Map<string, PlatformFeeReport["summary"][number]>();
  const paid = trips.filter((t) => t.status === "completed" && inPeriod(t.completed_at, period));
  for (const t of paid) {
    const op = t.market === "CA-QC" ? "PROTAXI" : null;
    const key = `${t.market}|${t.service_type}`;
    const g = groups.get(key) ?? { market: t.market, operator_code: op, service_type: t.service_type, trips: 0, charged_cents: 0, refunded_cents: 0, fee_cents: 0, fee_net_cents: 0, paid_out_cents: 0 };
    g.trips++; g.charged_cents += t.charged_cents!; g.refunded_cents += t.refunded_cents; g.fee_cents += t.fee_cents;
    g.fee_net_cents += t.fee_cents - Math.round(t.fee_cents * (t.refunded_cents / t.charged_cents!));
    g.paid_out_cents += t.charged_cents! - t.fee_cents + t.tip_cents;
    groups.set(key, g);
  }
  const summary = [...groups.values()];
  return {
    period, summary,
    total: { trips: paid.length, charged_cents: summary.reduce((s, g) => s + g.charged_cents, 0), fee_cents: summary.reduce((s, g) => s + g.fee_cents, 0), fee_net_cents: summary.reduce((s, g) => s + g.fee_net_cents, 0) },
    detail: { title: "Frais plateforme", period, columns: [], rows: [], warnings: [] },
  };
}

const VERIFIED_DOCS = ["Permis de conduire classe 4C (SAAQ)", "Attestation d’antécédents judiciaires", "Formation chauffeur de taxi (CTQ)", "Preuve d’assurance du véhicule", "Inspection mécanique SAAQ", "Immatriculation du véhicule"];
const $ = (c: number) => (c / 100).toFixed(2).replace(".", ",");
function quebecReport(kind: QuebecReportKind, period: string): QuebecReport {
  const qc = trips.filter((t) => t.market === "CA-QC" && inPeriod(t.requested_at, period));
  const warnings = ["Données de démonstration : ce rapport n’est pas à transmettre."];
  switch (kind) {
    case "ctq-trips": case "trip-register":
      return { title: kind === "ctq-trips" ? "Données de courses (CTQ)" : "Registre des courses", period, warnings,
        columns: ["Date", "Course", "Service", "Départ", "Arrivée", "Km", "Montant ($)", "Chauffeur", "Statut"],
        rows: qc.map((t) => [localDay(t.requested_at), t.id.slice(0, 8), t.service_type === "taxi" ? "Taxi" : "Livraison", t.pickup_address ?? "", t.dropoff_address ?? "", (t.distance_m / 1000).toFixed(1).replace(".", ","), t.charged_cents ? $(t.charged_cents) : "", t.driver_name ?? "", t.status]) };
    case "adapted-requests":
      return { title: "Demandes de transport adapté", period, warnings, columns: ["Date", "Course", "Demande", "Réponse"], rows: [] };
    case "vehicles":
      return { title: "Registre des véhicules", warnings, columns: ["Plaque", "Marque", "Modèle", "Année", "NIV", "Propriétaire", "Statut"],
        rows: vehicles.map(({ vehicle: v }) => [v.plate, v.make, v.model, v.model_year, v.vin, v.owner_name, v.status === "registered" ? "Inscrit" : v.status === "pending" ? "En attente" : "Radié"]) };
    case "drivers":
      return { title: "Registre des chauffeurs", warnings, columns: ["Nom", "Téléphone", "Type", "Statut", "Inscrit le"],
        rows: drivers.map((d) => [d.full_name ?? "", d.phone ?? "", d.driver_class === "delivery_only" ? "Livraison" : "Taxi et livraison", d.status, localDay(d.created_at)]) };
    case "driver-tax": {
      const by = new Map<string, number[]>();
      for (const t of qc) if (t.status === "completed" && t.driver_name) { const a = by.get(t.driver_name) ?? [0, 0]; a[0]!++; a[1]! += t.charged_cents!; by.set(t.driver_name, a); }
      return { title: "Revenus des chauffeurs (Revenu Québec)", period, warnings, columns: ["Chauffeur", "Courses", "Revenus bruts ($)", "TPS ($)", "TVQ ($)"],
        rows: [...by].map(([n, [c, s]]) => [n, c!, $(s!), $(Math.round(s! * 0.05 / 1.14975)), $(Math.round(s! * 0.09975 / 1.14975))]) };
    }
    case "redevance": {
      const n = qc.filter((t) => t.status === "completed" && t.service_type === "taxi").length;
      return { title: "Redevance par course", period, warnings, columns: ["Période", "Courses taxi", "Redevance ($)"], rows: [[period, n, $(n * 90)]] };
    }
  }
}

function ops(): OpsReport {
  const stuck = trips.filter((t) => t.status === "requested").length;
  return {
    ok: true, status: "ok", at: new Date().toISOString(),
    checks: [
      { name: "database", status: "ok", value: 3, detail: "Démo : aucun serveur" },
      { name: "migrations", status: "ok", value: 0 },
      { name: "trips_stuck_in_dispatch", status: "ok", value: stuck ? 0 : 0 },
      { name: "trips_running_too_long", status: "ok", value: 0 },
      { name: "quebec_sales_pending", status: "warn", value: 2, detail: "Démo : MEV en simulation" },
      { name: "payments_failed_24h", status: "ok", value: 0 },
      { name: "driver_transfers_failed", status: "ok", value: 0 },
      { name: "server_errors_15min", status: "ok", value: 0 },
    ],
  };
}

const billing: QuebecBillingStatus = {
  recorder: "simulation", certified: false, rides_enabled: true, device_id: "DEMO-SRS-0001",
  transmitted: 0, simulated: trips.filter((t) => t.market === "CA-QC" && t.status === "completed" && t.service_type === "taxi").length, waiting: 2, overdue: 0,
  waiting_list: trips.filter((t) => t.status === "completed" && t.market === "CA-QC").slice(0, 2).map((t, i) => ({
    id: `sev-${i}`, sev_number: 9001 + i, trip_id: t.id, kind: "invoice", status: "waiting", attempts: 1, last_error: "Simulation : non transmis",
    created_at: t.completed_at!, transmit_by: new Date(Date.parse(t.completed_at!) + 86_400_000).toISOString(), total_cents: t.charged_cents!,
  })),
};

/** Handles one request the way the API would. */
async function route(method: string, url: URL, body: Json): Promise<Response> {
  const p = url.pathname, q = url.searchParams;
  let m: RegExpExecArray | null;

  // Sign-in: any email and any password (staff never get codes).
  if (p === "/v1/auth/otp/start") return fail(400, "use_password");
  if (p === "/v1/auth/staff/login") {
    const login = typeof body.login === "string" ? body.login : body.email;
    if (typeof login !== "string" || !login.trim()) return fail(401, "invalid_credentials");
    if (typeof body.password !== "string" || !body.password) return fail(401, "invalid_credentials");
    staffEmail = login.trim().toLowerCase();
    return ok({ ...session(), must_change_password: false });
  }
  if (p === "/v1/auth/staff/password") {
    if (typeof body.new_password !== "string" || body.new_password.length < 12) return fail(400, "password_too_short");
    if (body.new_password === body.current_password) return fail(400, "password_unchanged");
    return ok(session());
  }
  if (p === "/v1/auth/refresh") return ok(session());
  if (p === "/v1/auth/logout") return ok({});
  if (p === "/v1/auth/me") return ok({ role: "admin", user: session().user });

  const insp = inspectionRoute(method, p, body);
  if (insp) return insp;
  const acc = accountingRoute(p, q);
  if (acc) return acc;
  if (p === "/v1/admin/payments/accounts") return ok({ enabled: true, accounts: DEMO_STRIPE_ACCOUNTS });
  if (p === "/v1/admin/ops") return ok(ops());
  if (p === "/v1/admin/live") return ok(live());
  if (p === "/v1/admin/reports/payouts") return ok(payoutsReport(q.get("from") ?? "", q.get("to") ?? ""));
  if (p === "/v1/admin/tariffs") return ok(tariffs);
  if ((m = /^\/v1\/admin\/tariffs\/([^/]+)$/.exec(p))) {
    const t = tariffs.find((x) => x.id === m![1]); if (!t) return fail(404, "not_found");
    const { reason, ...patch } = body;
    Object.assign(t, patch, { version: t.version + 1 });
    changes.unshift({ id: `chg-${Date.now()}`, changed_at: new Date().toISOString(), changed_by: "demo-staff", changed_by_name: STAFF_NAME, area: "tariff", target: t.id, before: null, after: patch, reason: (reason as string) ?? null });
    return ok({ id: t.id, version: t.version });
  }

  if ((m = /^\/v1\/admin\/drivers\/([^/]+)$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]); if (!d) return fail(404, "driver_not_found");
    const { vehicle: _v, market, online: _o, ...base } = d;
    const mine = trips.filter((t) => t.driver_id === d.id);
    const recent = mine.filter((t) => Date.parse(t.requested_at) > Date.now() - 30 * 86_400_000);
    const done = recent.filter((t) => t.status === "completed");
    const car = vehicles.find((v) => v.driver_id === d.id)?.vehicle ?? null;
    const docs = [
      ...permits.filter((x) => x.driver_id === d.id).map((x) => ({ id: x.id, jurisdiction_code: x.jurisdiction_code, permit_type: x.permit_type, status: x.status, expires_at: x.expires_at, created_at: x.created_at, reviewed_at: null, review_note: x.review_note, has_document: true })),
      ...Array.from({ length: d.documents_verified }, (_, i) => ({ id: `${d.id}-v${i}`, jurisdiction_code: market === "CA-QC" ? "CA-QC" : "CA-ON-OTTAWA", permit_type: VERIFIED_DOCS[i % VERIFIED_DOCS.length]!, status: "verified", expires_at: new Date(Date.now() + (i === 2 ? 20 : 150 + i * 60) * 86_400_000).toISOString().slice(0, 10), created_at: d.created_at, reviewed_at: d.created_at, review_note: null, has_document: true })),
    ];
    const userId = `u-${d.id}`;
    const n = drivers.indexOf(d);
    const day = 86_400_000;
    const ago = (days: number, h = 0) => new Date(Date.now() - days * day - h * 3600_000).toISOString();
    const rated = driverRated(d);
    const flag = ratingOf(rated.map((r) => r.stars));
    const comments = ["Très poli, auto propre.", "Conduite prudente, merci !", "A attendu patiemment.", "Un peu en retard."];
    const by: Record<string, number> = {};
    rated.forEach((r) => { by[String(r.stars)] = (by[String(r.stars)] ?? 0) + 1; });
    const avg = rated.length ? Math.round((rated.reduce((a, r) => a + r.stars, 0) / rated.length) * 100) / 100 : null;
    const offered = d.status === "approved" ? 12 + n * 3 : 0, accepted = Math.round(offered * (0.95 - (n % 4) * 0.06)), declined = Math.floor((offered - accepted) / 2);
    const cancelledRecent = recent.filter((t) => t.status === "cancelled").length;
    const share = (t: DemoTrip) => t.charged_cents! - t.fee_cents + t.tip_cents;
    const monthsMap = new Map<string, { month: string; trips: number; earned_cents: number; tips_cents: number; tax_cents: number; fee_cents: number }>();
    for (const t of mine.filter((x) => x.status === "completed" && x.charged_cents)) {
      const month = t.requested_at.slice(0, 7);
      const row = monthsMap.get(month) ?? { month, trips: 0, earned_cents: 0, tips_cents: 0, tax_cents: 0, fee_cents: 0 };
      row.trips++; row.earned_cents += share(t); row.tips_cents += t.tip_cents; row.tax_cents += Math.round(t.charged_cents! * 0.13); row.fee_cents += t.fee_cents;
      monthsMap.set(month, row);
    }
    const staff = (name: string | null, id = "demo-staff") => ({ staff_user_id: id, staff_name: name });
    const notes = [...(demoNotes.get(d.id) ?? []), ...(n % 3 === 0 ? [{ id: `${d.id}-n1`, kind: "note" as const, detail: {}, note: "A appelé pour le renouvellement de son assurance : nouveau certificat promis cette semaine.", created_at: ago(6, 3), ...staff("repartition", "staff-2") }] : [])];
    const history = [
      ...(d.status === "suspended" ? [{ id: `${d.id}-h3`, kind: "status" as const, detail: { from: "approved", to: "suspended" }, note: "Plainte d’un client, en attente d’entrevue.", created_at: ago(4), ...staff(STAFF_NAME) }] : []),
      ...(d.status !== "pending_review" ? [{ id: `${d.id}-h2`, kind: "status" as const, detail: { from: "pending_review", to: "approved" }, note: null, created_at: ago(Math.max(1, (Date.now() - Date.parse(d.created_at)) / day - 3)), ...staff(STAFF_NAME) }] : []),
    ];
    const docEvents = d.status !== "pending_review" ? [{ id: `${d.id}-h1`, kind: "document_verified" as const, detail: { permit_type: VERIFIED_DOCS[0]! }, note: null, created_at: ago(Math.max(1, (Date.now() - Date.parse(d.created_at)) / day - 2)), ...staff("repartition", "staff-2") }] : [];
    const signedUp = { id: "signed-up", kind: "signed_up" as const, detail: { to: "pending_review" }, note: null, created_at: d.created_at, staff_user_id: null, staff_name: null };
    const audit = [...notes, ...history, ...docEvents].sort((a, b) => b.created_at.localeCompare(a.created_at));
    const done30 = done.length;
    const byDriverRecent = mine.filter((t) => t.status === "cancelled" && t.cancel_reason_by === "driver" && Date.parse(t.requested_at) > Date.now() - 30 * day).length;
    return ok({
      driver: { ...base, photo_url: demoPhotos.get(d.id) ?? null, user_id: userId, email: null, locale: n % 5 === 3 ? "en-CA" : "fr-CA", disabled_at: disabledUsers.get(userId) ?? null, gst_hst_number: d.tax_remitter === "driver" ? "765432109 RT0001" : null, qst_number: d.tax_remitter === "driver" ? "1098765432 TQ0001" : null, licence_file_number: vehicles.find((v) => v.driver_id === d.id)?.licence_file_number ?? null, registered_at: d.status === "approved" ? d.created_at : null, struck_off_at: null, home_jurisdiction: market, can_deliver_parcel: true, conditions_verified_at: d.status === "approved" ? d.created_at : null, last_seen_at: d.online ? ago(0, 0.1) : ago(1 + (n % 3), 5) },
      documents: docs, vehicle: car ? { ...car, conditions_verified_at: car.registered_at, created_at: d.created_at } : null,
      stats: { completed: mine.filter((t) => t.status === "completed").length, completed_30d: done30, cancelled_30d: cancelledRecent, charged_30d_cents: done.reduce((a, t) => a + t.charged_cents!, 0), fee_30d_cents: done.reduce((a, t) => a + t.fee_cents, 0), last_trip_at: mine[0]?.requested_at ?? null,
        cancelled_by_rider_30d: cancelledRecent - byDriverRecent, cancelled_by_driver_30d: byDriverRecent, cancelled_by_staff_30d: 0, taxi_completed: mine.filter((t) => t.status === "completed" && t.service_type === "taxi").length, parcel_completed: mine.filter((t) => t.status === "completed" && t.service_type === "parcel").length,
        tips_30d_cents: done.reduce((a, t) => a + t.tip_cents, 0), distance_30d_m: done.reduce((a, t) => a + t.distance_m, 0), first_trip_at: mine[mine.length - 1]?.requested_at ?? null,
        cancellation_rate: done30 + cancelledRecent ? cancelledRecent / (done30 + cancelledRecent) : null },
      offers: { offered, accepted, declined, missed: offered - accepted - declined, acceptance_rate: offered ? accepted / offered : null,
        recent_missed: trips.filter((t) => t.driver_id !== d.id).slice(0, Math.min(5, offered - accepted)).map((t, i) => ({
          trip_id: t.id, result: i % 3 ? "timeout" as const : "declined" as const, offered_at: t.requested_at, service_type: t.service_type,
          pickup_address: t.pickup_address, dropoff_address: t.dropoff_address, distance_m: t.distance_m, estimate_cents: t.estimate_cents })) },
      rating: { average: avg, count: rated.length, average_30d: avg, average_recent: flag.average, low: flag.low, count_30d: rated.filter((r) => Date.parse(r.t.requested_at) > Date.now() - 30 * day).length, by_stars: by,
        comments: rated.slice(0, 4).map((r, i) => ({ trip_id: r.t.id, stars: r.stars, comment: comments[(i + n) % comments.length]!, created_at: r.t.completed_at ?? r.t.requested_at })).filter((_, i) => i < 2 + (n % 2)) },
      online: d.status === "approved" ? { online_7d_s: (18 + (n % 5) * 4) * 3600 + 1500, online_30d_s: (80 + n * 3) * 3600, shifts_30d: 18 + (n % 6), last_shift_at: ago(0, 3), on_shift: d.online } : { online_7d_s: 0, online_30d_s: 0, shifts_30d: 0, last_shift_at: null, on_shift: false },
      trips: mine.slice(0, 25).map((t) => ({ id: t.id, service_type: t.service_type, status: t.status, requested_at: t.requested_at, completed_at: t.completed_at, pickup_address: t.pickup_address, dropoff_address: t.dropoff_address, distance_m: t.distance_m, amount_cents: t.charged_cents ?? t.estimate_cents, fee_cents: t.fee_cents, tip_cents: t.tip_cents, cancelled_by: t.status === "cancelled" ? t.cancel_reason_by ?? "rider" : null, cancel_reason: t.cancel_reason ?? null, stars: rated.find((r) => r.t.id === t.id)?.stars ?? null, rider_name: t.rider_name })),
      cancellations: demoCancellations(mine),
      payouts: { paid_30d_cents: done.reduce((a, t) => a + share(t), 0), held_cents: 0, failed: 0, paid_all_cents: mine.filter((t) => t.status === "completed" && t.charged_cents).reduce((a, t) => a + share(t), 0) },
      earnings: [...monthsMap.values()].sort((a, b) => b.month.localeCompare(a.month)),
      transfers: mine.filter((t) => t.status === "completed" && t.charged_cents).slice(0, 20).map((t) => ({ id: `tr-${t.id}`, trip_id: t.id, amount_cents: share(t), status: "sent", created_at: t.completed_at ?? t.requested_at, sent_at: t.completed_at ?? t.requested_at, kind: "fare" })),
      payout_account: d.status === "pending_review" ? null : { details_submitted: true, payouts_enabled: n !== 7, transfers_active: n !== 7, requirements_due: n === 7 ? ["external_account"] : [], created_at: d.created_at, updated_at: d.created_at },
      notes, status_history: [...history, signedUp], audit,
    });
  }
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/notes$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]); if (!d) return fail(404, "driver_not_found");
    const text = typeof body.note === "string" ? body.note.trim() : "";
    if (!text) return fail(400, "note_required");
    const row = { id: `note-${Date.now()}`, kind: "note" as const, detail: {}, note: text, created_at: new Date().toISOString(), staff_user_id: "demo-staff", staff_name: STAFF_NAME };
    demoNotes.set(d.id, [row, ...(demoNotes.get(d.id) ?? [])]);
    return ok(row, 201);
  }
  if ((m = /^\/v1\/admin\/users\/([^/]+)\/(disable|enable)$/.exec(p))) {
    if (m[1] === "demo-staff") return fail(409, "cannot_disable_self");
    if (m[2] === "disable") disabledUsers.set(m[1]!, new Date().toISOString()); else disabledUsers.delete(m[1]!);
    const asDriver = drivers.find((x) => `u-${x.id}` === m![1]);
    if (asDriver && m[2] === "disable") { asDriver.active_mode = "offline"; asDriver.online = false; }
    const r = riders.find((x) => x.id === m![1]); if (r) r.disabled_at = disabledUsers.get(m[1]!) ?? null;
    return ok({ id: m[1], disabled_at: disabledUsers.get(m[1]!) ?? null });
  }
  if (p === "/v1/admin/staff" && method === "GET") return ok(staffList.map((x) => (x.user_id === "demo-staff" ? { ...x, username: staffEmail.includes("@") ? x.username : staffEmail, email: staffEmail.includes("@") ? staffEmail : null } : x)));
  if (p === "/v1/admin/staff" && method === "POST") {
    const username = String(body.username ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) return fail(400, "invalid_username");
    if (staffList.some((x) => x.username === username)) return fail(409, "username_taken");
    const role: DemoRole = DEMO_ROLES.includes(body.staff_role as DemoRole) ? (body.staff_role as DemoRole) : "reviewer";
    const typed = typeof body.password === "string" && body.password ? body.password : undefined;
    if (typed && typed.length < 12) return fail(400, "password_too_short");
    const email = typeof body.email === "string" && body.email ? body.email.trim().toLowerCase() : null;
    staffList.push({ user_id: `staff-${Date.now()}`, username, email, full_name: typeof body.full_name === "string" ? body.full_name : null, staff_role: role, created_at: new Date().toISOString(), disabled_at: null, last_seen_at: null as unknown as string, has_password: true, must_change_password: true, locked: false });
    return ok({ user_id: staffList.at(-1)!.user_id, username, email, staff_role: role, created: true, ...(typed ? {} : { temporary_password: demoTempPassword() }) });
  }
  if ((m = /^\/v1\/admin\/staff\/([^/]+)$/.exec(p)) && method === "PATCH") {
    const found = staffList.find((x) => x.user_id === m![1]); if (!found) return fail(404, "not_staff");
    if (found.user_id === "demo-staff" && body.staff_role && body.staff_role !== "super_admin") return fail(409, "cannot_demote_self");
    if (DEMO_ROLES.includes(body.staff_role as DemoRole)) found.staff_role = body.staff_role as DemoRole;
    return ok(found);
  }
  if ((m = /^\/v1\/admin\/staff\/([^/]+)\/password$/.exec(p))) {
    if (m[1] === "demo-staff") return fail(409, "use_change_password");
    const found = staffList.find((x) => x.user_id === m![1]); if (!found) return fail(404, "not_staff");
    found.must_change_password = true; found.locked = false;
    return ok({ user_id: found.user_id, temporary_password: demoTempPassword() });
  }
  if ((m = /^\/v1\/admin\/staff\/([^/]+)$/.exec(p))) {
    if (m[1] === "demo-staff") return fail(409, "cannot_remove_self");
    const i = staffList.findIndex((x) => x.user_id === m![1]); if (i < 0) return fail(404, "not_staff");
    staffList.splice(i, 1);
    return ok({ ok: true });
  }
  if (p === "/v1/admin/drivers") {
    const done = (id: string, s: string) => trips.filter((t) => t.driver_id === id && t.status === "completed" && t.service_type === s).length;
    return ok(drivers.filter((d) => !q.get("status") || d.status === q.get("status")).map((d) => {
      const { vehicle: _v, market: _m, online: _o, ...rest } = d;
      return { ...rest, rating: driverRating(d), taxi_trips: done(d.id, "taxi"), parcel_trips: done(d.id, "parcel") };
    }));
  }
  if (p === "/v1/admin/trip-reports") {
    const want = q.get("status") ?? "active";
    const all = demoReports();
    return ok({ reports: all.filter((r) => want === "all" || (want === "resolved") === (r.status === "resolved")), open: all.filter((r) => r.status === "open").length });
  }
  if ((m = /^\/v1\/admin\/trip-reports\/([^/]+)$/.exec(p))) {
    const r = demoReports().find((y) => y.id === m![1]); if (!r) return fail(404, "report_not_found");
    if (body.status) r.status = body.status as typeof r.status;
    if ("note" in body) r.staff_note = (body.note as string | null) || null;
    r.handled_at = new Date().toISOString(); r.handled_by_name = "Démo";
    return ok({ id: r.id, status: r.status, staff_note: r.staff_note, handled_at: r.handled_at });
  }
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/photo$/.exec(p))) {
    const url = body.image ? `data:image/jpeg;base64,${body.image as string}` : null;
    demoPhotos.set(m[1]!, url);
    return ok({ photo_url: url });
  }
  if (p === "/v1/admin/rating-reasons") return ok({ ...demoReasons, max: 12 });
  if ((m = /^\/v1\/admin\/rating-reasons\/(driver|customer)$/.exec(p)) && method === "PUT") {
    const side = m[1] as RatedSide;
    const words = (l: RatingReason[]) => l.map(({ fr, en }) => ({ fr, en }));
    const before = words(demoReasons[side]);
    demoReasons[side] = (body.reasons as RatingReason[]).map((r, i) => ({ id: r.id ?? `demo-${Date.now()}-${i}`, fr: r.fr, en: r.en }));
    changes.unshift({ id: `c-${Date.now()}`, changed_at: new Date().toISOString(), changed_by: "demo-staff", changed_by_name: STAFF_NAME, area: "rating_reasons", target: side, before, after: words(demoReasons[side]), reason: null });
    return ok({ reasons: demoReasons[side] });
  }
  if (p === "/v1/admin/ratings") {
    const [min, max] = q.get("stars") === "low" ? [1, 2] : q.get("stars") === "mid" ? [3, 4] : [1, 4];
    const lowDrivers = drivers.map((d) => ({ d, r: driverRating(d) })).filter((x) => x.r.low)
      .map(({ d, r }) => ({ id: d.id, full_name: d.full_name, phone: d.phone, status: d.status, average: r.average!, count: r.count, window_count: Math.min(50, r.count), low_count: driverRated(d).filter((x) => x.stars <= 2).length }));
    const lowRiders = riders.map((x, i) => ({ x, r: riderRating(i) })).filter((y) => y.r.low && !y.x.deleted_at)
      .map(({ x, r }) => ({ id: x.id, full_name: x.full_name, phone: x.phone, disabled_at: disabledUsers.get(x.id) ?? x.disabled_at, average: r.average!, count: r.count, window_count: Math.min(50, r.count), low_count: 2 }));
    const done = trips.filter((t) => t.status === "completed" && t.driver_id);
    const recent = [
      ...done.slice(0, 40).flatMap((t) => { const d = drivers.find((x) => x.id === t.driver_id)!; const st = driverRated(d).find((r) => r.t.id === t.id)?.stars ?? 5; return st < 5 ? [{ rated: "driver" as const, t, stars: st, reasons: st <= 2 ? someReasons("driver", 1, 3) : someReasons("driver", 0), comment: st <= 2 ? "Conduite brusque, n’a pas aidé avec les bagages." : null }] : []; }),
      ...done.slice(0, 3).map((t, i) => ({ rated: "rider" as const, t, stars: i === 0 ? 1 : 2, reasons: i === 0 ? someReasons("customer", 1) : someReasons("customer", 0), comment: i === 0 ? "Client impoli, a claqué la porte." : i === 1 ? "A fait attendre 10 minutes." : null })),
    ].filter((r) => r.stars >= min! && r.stars <= max!).map(({ rated, t, stars, reasons, comment }) => ({ rated, trip_id: t.id, stars, reasons, comment, created_at: t.completed_at ?? t.requested_at, driver_id: t.driver_id!, rider_id: t.rider_id, driver_name: t.driver_name, rider_name: t.rider_name }))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return ok({ rules: { showAfter: 3, window: 50, lowAverage: 4, lowMinCount: 5 }, drivers: lowDrivers, riders: lowRiders, recent });
  }
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/status$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]); if (!d) return fail(404, "not_found");
    const asTest = body.status === "approved" && body.test_driver === true;
    if (body.status === "approved" && !asTest && d.documents_pending > 0) return fail(409, "documents_not_reviewed");
    d.status = body.status as typeof d.status;
    if (d.status === "suspended") { d.active_mode = "offline"; d.online = false; }
    if (d.status === "approved") (d as { test_driver?: boolean }).test_driver = asTest;
    d.taxi_approved = d.status === "approved" && d.driver_class !== "delivery_only" && (asTest || d.documents_rejected === 0);
    return ok({ id: d.id, status: d.status, active_mode: d.active_mode, taxi_approved: d.taxi_approved, test_driver: asTest });
  }
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/tax-remitter$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]); if (!d) return fail(404, "not_found");
    d.tax_remitter = (body.tax_remitter as typeof d.tax_remitter) ?? null;
    return ok({ id: d.id, tax_remitter: d.tax_remitter });
  }

  if (p === "/v1/admin/permits") return ok(permits.filter((x) => x.status === "pending").map(({ status: _s, ...x }) => x));
  if ((m = /^\/v1\/admin\/permits\/([^/]+)\/document$/.exec(p))) {
    const x = permits.find((y) => y.id === m![1]); if (!x) return fail(404, "not_found");
    // The PDF sample is shown as a picture too: there is no file to sign in demo mode.
    return ok({ url: permitPicture(x), expires_at: new Date(Date.now() + 300_000).toISOString(), content_type: "image/svg+xml" });
  }
  if ((m = /^\/v1\/admin\/permits\/([^/]+)\/verify$/.exec(p))) {
    const x = permits.find((y) => y.id === m![1]); if (!x) return fail(404, "not_found");
    x.status = body.decision as "verified" | "rejected";
    const d = drivers.find((y) => y.id === x.driver_id)!;
    d.documents_pending--; if (x.status === "verified") d.documents_verified++; else d.documents_rejected++;
    const unlocked = d.documents_pending === 0 && d.documents_rejected === 0 && d.status === "approved" && d.driver_class !== "delivery_only";
    if (unlocked) d.taxi_approved = true;
    return ok({ id: x.id, verified_status: x.status, taxi_unlocked: unlocked });
  }

  if (p === "/v1/admin/trips") {
    const all = searchTrips(q);
    const before = q.get("before");
    const start = before ? all.findIndex((t) => t.requested_at < before) : 0;
    const limit = Number(q.get("limit") ?? 50);
    const page = start < 0 ? [] : all.slice(start, start + limit);
    return ok({ trips: page.map(row), next_before: start >= 0 && all.length > start + limit ? page.at(-1)!.requested_at : null });
  }
  if (p === "/v1/admin/disputes") return ok(trips.filter((t) => t.disputed).map(row));
  if ((m = /^\/v1\/admin\/trips\/([^/]+)\/(candidates|assign|redispatch|cancel)$/.exec(p))) return dispatchRoute(method, m[1]!, m[2]!, body);
  if (p === "/v1/admin/scheduled" || p.startsWith("/v1/admin/scheduled/")) return scheduledRoute(method, p, body);
  const promos = p.startsWith("/v1/admin/promo") ? promosRoute(method, p, body) : null;
  if (promos) return promos;
  const biz = p.startsWith("/v1/admin/business-accounts") ? businessRoute(method, p, q, body) : null;
  if (biz) return biz;
  if ((m = /^\/v1\/(?:admin\/)?trips\/([^/]+)(\/payments|\/refunds|\/receipt)?$/.exec(p))) {
    const t = trips.find((x) => x.id === m![1] || x.id.startsWith(m![1]!)); if (!t) return fail(404, "trip_not_found");
    if (m[2] === "/payments") return ok(payments(t));
    if (m[2] === "/receipt") { const r = receipt(t); return r ? ok(r) : fail(404, "no_receipt"); }
    if (m[2] === "/refunds") {
      const left = (t.charged_cents ?? 0) - t.refunded_cents;
      const amount = typeof body.amount_cents === "number" ? body.amount_cents : left;
      if (amount > left || amount <= 0) return fail(422, "refund_too_large");
      t.refunded_cents += amount;
      const reversal = body.reverse_driver ? Math.round(amount * 0.75) : 0;
      return ok({ id: `refund-${Date.now()}`, amount_cents: amount, reversal_cents: reversal, status: "succeeded" });
    }
    const { market: _m, fee_cents: _f, tip_cents: _t, ...detail } = t;
    return ok(detail);
  }
  if (p === "/v1/admin/riders") {
    const s = (q.get("q") ?? "").toLowerCase().replace(/[\s()-]/g, "");
    const service = q.get("service");
    const count = (id: string, sv: string) => trips.filter((t) => t.rider_id === id && t.service_type === sv).length;
    const people = [
      ...riders.map((r, i) => ({ ...r, rating: riderRating(i), taxi_trips: count(r.id, "taxi"), parcel_trips: count(r.id, "parcel") })),
      // Drivers show up only when searched for by name, phone...
      ...(s ? drivers.map((d, i) => ({ id: `u-${d.id}`, full_name: d.full_name, phone: d.phone, email: null, locale: "fr-CA", created_at: d.created_at, disabled_at: disabledUsers.get(`u-${d.id}`) ?? null, deleted_at: null, driver_id: d.id, staff_role: null, trips: i % 4, last_trip_at: null, charged_cents: 0, cancelled: 0, taxi_trips: i % 4, parcel_trips: 0 })) : []),
    ];
    return ok(people
      .filter((r) => !service || (service === "taxi" ? r.taxi_trips : r.parcel_trips) > 0)
      .filter((r) => s || !r.deleted_at)
      .filter((r) => [r.id, r.full_name, r.phone, r.email].join(" ").toLowerCase().replace(/[\s()-]/g, "").includes(s)));
  }
  if ((m = /^\/v1\/admin\/users\/([^/]+)\/delete$/.exec(p))) {
    if (trips.some((t) => (t.rider_id === m![1] || `u-${t.driver_id}` === m![1]) && ["requested", "matched", "arrived", "in_progress", "picked_up"].includes(t.status))) {
      return fail(409, "cannot_delete_yet", { blockers: [{ code: "active_trip", trip_ids: [] }] });
    }
    const r = riders.find((x) => x.id === m![1]); if (r) r.deleted_at = new Date().toISOString();
    return ok({ ok: true });
  }
  if (p === "/v1/admin/payouts/retry") { const n = payoutRetried ? 0 : 1; payoutRetried = true; return ok({ retried: n }); }

  if (p === "/v1/admin/vehicles") return ok(vehicles.filter((v) => !q.get("status") || v.vehicle.status === q.get("status")));
  if ((m = /^\/v1\/admin\/vehicles\/([^/]+)\/(verify|strike-off)$/.exec(p))) {
    const v = vehicles.find((x) => x.vehicle.id === m![1]); if (!v) return fail(404, "not_found");
    const now = new Date().toISOString();
    if (m[2] === "verify") Object.assign(v.vehicle, { status: "registered", registered_at: now }); else Object.assign(v.vehicle, { status: "struck_off", struck_off_at: now });
    return ok({ vehicle: v.vehicle });
  }

  if (p === "/v1/admin/quebec/billing") return ok(billing);
  if (p === "/v1/admin/quebec/billing/retry") return ok({ retried: 0 });
  if ((m = /^\/v1\/admin\/quebec\/reports\/([a-z-]+)$/.exec(p))) {
    const d = new Date();
    return ok(quebecReport(m[1] as QuebecReportKind, q.get("period") ?? `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`));
  }
  if (p === "/v1/admin/reports/platform-fees") return ok(feeReport(q.get("period") ?? ""));

  if (p === "/v1/admin/markets" && method === "GET") {
    return ok({
      markets, default_fee_rate: 0.2, tax_defaults: { quebec: "agent", other: "driver" },
      available_jurisdictions: [{ code: "CA-ON", name: "Ontario", level: "province" }, { code: "CA-QC-MONTREAL", name: "Montréal", level: "city" }],
    });
  }
  if (p === "/v1/admin/markets" && method === "POST") return fail(403, "demo_read_only");
  if ((m = /^\/v1\/admin\/markets\/([^/]+?)(\/fees)?$/.exec(p))) {
    const mk = markets.find((x) => x.market === decodeURIComponent(m![1]!)); if (!mk) return fail(404, "not_found");
    const { reason, ...patch } = body;
    if (m[2]) { mk.platform_fee = { ...(patch as Pick<typeof mk.platform_fee, "taxi" | "parcel">), placeholder: false }; }
    else {
      if (patch.platform_fee) mk.platform_fee = { ...(patch.platform_fee as Pick<typeof mk.platform_fee, "taxi" | "parcel">), placeholder: false };
      if (patch.brand) mk.brand = patch.brand as typeof mk.brand;
      if (patch.receipt) mk.receipt = patch.receipt as typeof mk.receipt;
      if (patch.parcel) mk.parcel = patch.parcel as typeof mk.parcel;
      if (patch.inspection) mk.inspection = patch.inspection as typeof mk.inspection;
      if (patch.rider_alerts) mk.rider_alerts = patch.rider_alerts as typeof mk.rider_alerts;
      if (patch.scheduling) mk.scheduling = { lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30, ...mk.scheduling, ...(patch.scheduling as object) };
      if (patch.pickup_rules) mk.pickup_rules = { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5, max_stops: 3, max_taxis: 3, ...mk.pickup_rules, ...(patch.pickup_rules as object) };
      if (patch.dispatch) mk.dispatch = { offer_timeout_sec: 40, chain_enabled: true, chain_radius_m: null, out_of_city_cents: null, ...mk.dispatch, ...(patch.dispatch as object) };
      if (patch.tax) { const r = (patch.tax as { remitter: typeof mk.tax.remitter }).remitter; mk.tax = { ...mk.tax, remitter: r, in_force: r ?? mk.tax.default_remitter }; }
    }
    mk.version++;
    changes.unshift({ id: `chg-${Date.now()}`, changed_at: new Date().toISOString(), changed_by: "demo-staff", changed_by_name: STAFF_NAME, area: m[2] ? "platform_fee" : (Object.keys(patch)[0] as "market") ?? "market", target: mk.market, before: null, after: patch, reason: (reason as string) ?? null });
    return ok({ id: mk.id, version: mk.version, changed: Object.keys(patch) });
  }
  if (p === "/v1/admin/operators" && method === "GET") return ok(demoOperators());
  const opPath = /^\/v1\/admin\/operators\/([^/]+)$/.exec(p);
  if ((p === "/v1/admin/operators" && method === "POST") || opPath) {
    m = opPath;
    const { reason: _r, markets: where, ...o } = body as { reason?: string; markets?: string[] } & Record<string, unknown>;
    const code = m ? decodeURIComponent(m[1]!) : String(o.legal_name ?? "OP").toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 30);
    const cur = DEMO_OPERATORS.find((x) => x.code === code);
    if (m && !cur) return fail(404, "operator_not_found");
    const op = { ...(cur ?? { code, services: ["taxi", "parcel"] }), ...o } as unknown as OperatorSettings;
    if (cur) Object.assign(cur, op); else DEMO_OPERATORS.push(op);
    const services = op.services ?? ["taxi", "parcel"];
    const keep = where ?? markets.filter((mk) => mk.operator?.code === code || mk.parcel_operator?.code === code).map((mk) => mk.market);
    for (const mk of markets) {
      const want = keep.includes(mk.market);
      if (want && services.includes("taxi")) mk.operator = op; else if (mk.operator?.code === code) mk.operator = null;
      if (want && services.includes("parcel")) mk.parcel_operator = op; else if (mk.parcel_operator?.code === code) mk.parcel_operator = null;
    }
    return ok(op, m ? 200 : 201);
  }
  if (p === "/v1/admin/settings/changes") return ok({ changes: changes.slice(0, Number(q.get("limit") ?? 50)) });

  return fail(404, "not_in_demo", { detail: `${method} ${p}` });
}

/** fetch() for the API client in demo mode. */
export const demoFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? "GET").toUpperCase();
  let body: Json = {};
  try { body = init?.body ? JSON.parse(String(init.body)) : {}; } catch { /* not JSON */ }
  await later();
  return route(method, url, body);
};

/** Demo: a driver's cancels by reason, built from their trips. */
function demoCancellations(mine: DemoTrip[]): NonNullable<AdminDriverProfile["cancellations"]> {
  const recent30 = Date.now() - 30 * 24 * 3600_000;
  const all = mine.flatMap((t) => (t.cancellations ?? []).map((c) => ({ ...c, trip_id: t.id })));
  const tally = (list: typeof all) => list.reduce<Record<string, number>>((m, c) => ({ ...m, [c.reason]: (m[c.reason] ?? 0) + 1 }), {});
  const in30 = all.filter((c) => Date.parse(c.created_at) > recent30);
  return {
    by_driver_30d: tally(in30.filter((c) => c.cancelled_by === "driver")),
    by_rider_30d: tally(in30.filter((c) => c.cancelled_by === "rider")),
    by_driver_all: tally(all.filter((c) => c.cancelled_by === "driver")),
    recent: all.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 15),
  };
}
