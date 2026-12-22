/**
 * Sample data for demo mode: Pro Taxi in Gatineau (Quebec) and TransPo in Ottawa, a dozen drivers,
 * riders and about three weeks of rides and parcels ending today. Made up; any resemblance to real
 * people is accidental. Generated from a fixed seed so every visit shows the same story.
 */
import type {
  AdminDriver, AdminMarket, AdminPerson, AdminTripDetail, DriverVehicle, PendingPermit, SettingsChange, TariffRow, TripStatusName,
} from "@transpo/client";

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261211);
const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)]!;
const uuid = (prefix: string, n: number) => `${prefix}${String(n).padStart(4, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const NOW = Date.now();

/** Places in Gatineau and Ottawa with coordinates (approximate). */
const GATINEAU: [string, number, number][] = [
  ["Promenades Gatineau, 1100 boul. Maloney O.", 45.4870, -75.6455],
  ["Hôpital de Gatineau, 909 boul. La Vérendrye O.", 45.4848, -75.6830],
  ["Cégep de l’Outaouais, 333 boul. de la Cité-des-Jeunes", 45.4436, -75.7457],
  ["Place du Portage, 50 rue Victoria", 45.4256, -75.7183],
  ["Casino du Lac-Leamy, 1 boul. du Casino", 45.4407, -75.7340],
  ["Gare d’autobus Rapibus Labrosse", 45.4810, -75.6230],
  ["Aéroport exécutif Gatineau-Ottawa", 45.5217, -75.5636],
  ["Les Galeries de Hull, 320 boul. Saint-Joseph", 45.4489, -75.7357],
  ["Centre Robert-Guertin, 125 rue de Carillon", 45.4293, -75.7230],
  ["Université du Québec en Outaouais, 283 boul. Alexandre-Taché", 45.4220, -75.7387],
  ["Marché Notre-Dame, Aylmer", 45.3966, -75.8429],
  ["Maxi Buckingham, 500 av. de Buckingham", 45.5856, -75.4172],
  ["Hôpital de Hull, 116 boul. Lionel-Émond", 45.4497, -75.7517],
  ["Costco Gatineau, 1100 boul. Maloney O.", 45.4882, -75.6491],
  ["Musée canadien de l’histoire, 100 rue Laurier", 45.4300, -75.7090],
];
const OTTAWA: [string, number, number][] = [
  ["Rideau Centre, 50 Rideau St", 45.4255, -75.6920],
  ["Ottawa Train Station, 200 Tremblay Rd", 45.4166, -75.6516],
  ["Ottawa Hospital General, 501 Smyth Rd", 45.4017, -75.6497],
  ["Lansdowne Park, 1015 Bank St", 45.3983, -75.6838],
  ["ByWard Market, 55 ByWard Market Sq", 45.4289, -75.6920],
  ["Bayshore Shopping Centre", 45.3471, -75.8063],
];

/** Name shown in the settings change log for changes made in the demo. */
export const STAFF_NAME = "Démo";

/* ---------------------------------------------------------------- Drivers */

const DRIVER_NAMES = [
  "Jean-François Tremblay", "Nadia Bouchard", "Mohamed El Amrani", "Sophie Gagnon", "Patrick Lévesque", "Fatima Diallo",
  "Marc-André Roy", "Isabelle Côté", "Karim Haddad", "Julie Pelletier", "Daniel Ouellet", "Amélie Fortin", "Samuel Joseph", "Linh Nguyen",
];

export interface DemoDriver extends AdminDriver {
  vehicle?: { plate: string; make: string; model: string };
  market: "CA-QC" | "CA-ON-OTTAWA";
  online: boolean;
}

const CARS: [string, string][] = [["Toyota", "Camry Hybride"], ["Toyota", "Prius"], ["Hyundai", "Ioniq 5"], ["Kia", "Niro EV"], ["Ford", "Escape Hybride"], ["Toyota", "Sienna"], ["Honda", "Accord Hybride"]];

export const drivers: DemoDriver[] = DRIVER_NAMES.map((full_name, i) => {
  const pending = i >= 11;
  const suspended = i === 10;
  const delivery = i === 8 || i === 13;
  const [make, model] = CARS[i % CARS.length]!;
  return {
    id: uuid("d0", i + 1),
    full_name,
    phone: `+1 819 555-${String(1100 + i * 7).padStart(4, "0")}`,
    driver_class: delivery ? "delivery_only" : "taxi_and_delivery",
    vehicle_type: delivery ? "car" : i === 5 ? "minivan" : "sedan",
    status: pending ? "pending_review" : suspended ? "suspended" : "approved",
    taxi_approved: !pending && !suspended && !delivery,
    active_mode: pending || suspended || i % 3 === 0 ? "offline" : delivery ? "parcel" : "both",
    created_at: iso(NOW - (pending ? (i - 10) * DAY : (120 - i * 6) * DAY)),
    documents_verified: pending ? (i === 11 ? 2 : 0) : delivery ? 3 : 6,
    documents_pending: pending ? (i === 11 ? 2 : 4) : 0,
    documents_rejected: i === 12 ? 1 : 0,
    tax_remitter: i === 4 ? "driver" : null,
    vehicle: { plate: `T${String(10 + i * 3).padStart(2, "0")} ${["FXK", "GHB", "PTX", "QCT"][i % 4]}`, make, model },
    market: i === 9 ? "CA-ON-OTTAWA" : "CA-QC",
    online: !pending && !suspended && i % 3 !== 0,
  };
});

/* ---------------------------------------------------------------- Riders */

const RIDER_NAMES = [
  "Chantal Lefebvre", "Robert Charbonneau", "Émilie Gauthier", "Ahmed Benali", "Claire Desjardins", "Olivier Martel", "Grace Mensah",
  "Luc Bergeron", "Maria Santos", "Vincent Lacroix", "Hélène Paquette", "Thomas Wright", "Yasmine Cherif", "Pierre Morin", "Anne Beaulieu",
  "Kevin O’Brien", "Josée Bélanger", "Martin Proulx",
];

export const riders: AdminPerson[] = RIDER_NAMES.map((full_name, i) => ({
  id: uuid("a0", i + 1),
  full_name,
  phone: `+1 819 555-${String(2000 + i * 13).padStart(4, "0")}`,
  email: `${full_name.split(" ")[0]!.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "")}.${i + 1}@example.com`,
  locale: i % 4 === 3 ? "en-CA" : "fr-CA",
  created_at: iso(NOW - (200 - i * 9) * DAY),
  disabled_at: null, deleted_at: i === 17 ? iso(NOW - 3 * DAY) : null,
  driver_id: null, staff_role: null,
  trips: 0, last_trip_at: null, charged_cents: 0, cancelled: 0,
}));

/* ---------------------------------------------------------------- Tariffs (CTQ 2026 style, illustrative) */

export const tariffs: TariffRow[] = [
  { id: uuid("f0", 1), jurisdiction_code: "CA-QC", service_type: "taxi", period: "day", window_start: "05:00", window_end: "23:00", base_fare_cents: 410, per_km_cents: 205, per_min_wait_cents: 73, taxes_included: true, max_surge_multiplier: 1, multiplier: 1, version: 3 },
  { id: uuid("f0", 2), jurisdiction_code: "CA-QC", service_type: "taxi", period: "night", window_start: "23:00", window_end: "05:00", base_fare_cents: 475, per_km_cents: 235, per_min_wait_cents: 84, taxes_included: true, max_surge_multiplier: 1, multiplier: 1, version: 3 },
  { id: uuid("f0", 3), jurisdiction_code: "CA-QC", service_type: "parcel", period: "day", window_start: "00:00", window_end: "24:00", base_fare_cents: 899, per_km_cents: 120, per_min_wait_cents: 0, taxes_included: false, max_surge_multiplier: 1.5, multiplier: 1, version: 2 },
  { id: uuid("f0", 4), jurisdiction_code: "CA-ON-OTTAWA", service_type: "taxi", period: "day", window_start: "00:00", window_end: "24:00", base_fare_cents: 425, per_km_cents: 199, per_min_wait_cents: 68, taxes_included: false, max_surge_multiplier: 1, multiplier: 1, version: 1 },
  { id: uuid("f0", 5), jurisdiction_code: "CA-ON-OTTAWA", service_type: "parcel", period: "day", window_start: "00:00", window_end: "24:00", base_fare_cents: 899, per_km_cents: 125, per_min_wait_cents: 0, taxes_included: false, max_surge_multiplier: 1.5, multiplier: 1, version: 1 },
];

/* ---------------------------------------------------------------- Trips */

export interface DemoTrip extends AdminTripDetail {
  market: "CA-QC" | "CA-ON-OTTAWA";
  fee_cents: number;
  tip_cents: number;
}

function km(a: [string, number, number], b: [string, number, number]) {
  const dLat = (b[1] - a[1]) * 111_000, dLng = (b[2] - a[2]) * 78_500;
  return Math.max(1200, Math.round(Math.hypot(dLat, dLng) * 1.3));
}

const ACTIVE: TripStatusName[] = ["requested", "matched", "arrived", "in_progress"];

/** Demo: why a cancelled trip was cancelled. Some by the rider, some by the driver (no-show, rider asked). */
const DEMO_RIDER_REASONS = ["driver_late", "already_left", "changed_plans", "driver_low_rating", "waited_too_long", "other"] as const;
function demoCancel(n: number, status: string, req: number, driver: { id: string; name: string | null } | null): Pick<DemoTrip, "cancel_reason" | "cancel_reason_by" | "cancellations"> {
  if (status !== "cancelled") return { cancel_reason: null, cancel_reason_by: null, cancellations: [] };
  const byDriver = !!driver && n % 4 === 1;
  const reason = byDriver ? (n % 8 === 1 ? "rider_no_show" : "rider_asked") : DEMO_RIDER_REASONS[n % DEMO_RIDER_REASONS.length]!;
  const note = reason === "other" ? "Rendez-vous annulé" : null;
  return {
    cancel_reason: reason, cancel_reason_by: byDriver ? "driver" : "rider",
    cancellations: [{
      cancelled_by: byDriver ? "driver" : "rider", reason, note, trip_status: reason === "rider_no_show" ? "arrived" : driver ? "matched" : "requested",
      outcome: "cancelled", created_at: new Date(req + 5 * 60_000).toISOString(), driver_id: driver?.id ?? null, driver_name: driver?.name ?? null,
    }],
  };
}

function makeTrips(): DemoTrip[] {
  const out: DemoTrip[] = [];
  const approved = drivers.filter((d) => d.status === "approved");
  let n = 0;
  for (let day = 20; day >= 0; day--) {
    const count = day === 0 ? 14 : 8 + Math.floor(rand() * 10);
    for (let k = 0; k < count; k++) {
      n++;
      const parcel = rand() < 0.28;
      const ottawa = rand() < 0.12;
      const places = ottawa ? OTTAWA : GATINEAU;
      const from = pick(places);
      let to = pick(parcel ? [...GATINEAU, ...OTTAWA] : places);
      if (to === from) to = places[(places.indexOf(from) + 3) % places.length]!;
      const dist = km(from, to);
      const wait = Math.floor(rand() * 420);
      // Today: the last few trips are still running.
      const requested = new Date(NOW - day * DAY);
      requested.setHours(Math.floor(6 + rand() * 17), Math.floor(rand() * 60), 0, 0);
      // Today: spread over the hours since 6 a.m. (at least the last 3 hours), the newest a few minutes ago.
      const since6 = Math.max(3 * 3600_000, NOW - new Date(NOW).setHours(6, 0, 0, 0));
      const back = count - k; // 1 = newest
      const req = day === 0 ? (back <= 4 ? NOW - back * 4 * 60_000 : NOW - 20 * 60_000 - (back / count) * since6) : requested.getTime();
      let status: TripStatusName = "completed";
      if (day === 0 && k >= count - 4) status = ACTIVE[count - 1 - k]!;
      else if (rand() < 0.07) status = "cancelled";
      if (parcel && status === "in_progress") status = "picked_up";
      const rider = riders[Math.floor(rand() * (riders.length - 1))]!;
      const pool = approved.filter((d) => (parcel ? true : d.taxi_approved) && (ottawa ? true : d.market === "CA-QC"));
      const driver = status === "requested" || (status === "cancelled" && rand() < 0.5) ? null : pick(pool);
      const t = parcel ? tariffs[ottawa ? 4 : 2]! : tariffs[ottawa ? 3 : 0]!;
      const fare = t.base_fare_cents + Math.round((dist / 1000) * t.per_km_cents) + Math.round((wait / 60) * t.per_min_wait_cents);
      const estimate = Math.round(fare * (0.92 + rand() * 0.12));
      const done = status === "completed";
      const pretax = Math.round(fare / (t.taxes_included ? 1.14975 : 1));
      const tip = done && !parcel && rand() < 0.45 ? Math.round(fare * pick([0.1, 0.15, 0.2])) : 0;
      const started = done || status === "in_progress" || status === "picked_up" ? req + (4 + rand() * 8) * 60_000 : null;
      const completed = done ? started! + (dist / 1000) * 110_000 + wait * 1000 : null;
      const disputed = done && n % 47 === 0;
      const refunded = done && n % 31 === 0 ? Math.round(fare * 0.3) : 0;
      out.push({
        id: `${(0x7a000000 + n * 2654435).toString(16).slice(-8)}-${String(n).padStart(4, "0")}-4000-8000-${String(n).padStart(12, "0")}`,
        market: ottawa ? "CA-ON-OTTAWA" : "CA-QC",
        service_type: parcel ? "parcel" : "taxi",
        operator_type: "taxi",
        status,
        requested_at: iso(req), started_at: started ? iso(started) : null, completed_at: completed ? iso(completed) : null,
        cancelled_at: status === "cancelled" ? iso(req + 5 * 60_000) : null,
        scheduled_for: n % 23 === 0 ? iso(req + 3600_000) : null,
        pickup_address: from[0], dropoff_address: to[0],
        pickup: { lat: from[1], lng: from[2] }, dropoff: { lat: to[1], lng: to[2] },
        estimate_cents: estimate,
        charged_cents: done ? fare : null,
        rider_id: rider.id, rider_name: rider.full_name, rider_phone: rider.phone,
        driver_id: driver?.id ?? null, driver_name: driver?.full_name ?? null, driver_phone: driver?.phone ?? null,
        disputed, refunded_cents: refunded, staff_actions: [],
        ...demoCancel(n, status, req, driver ? { id: driver.id, name: driver.full_name } : null),
        payment_status: done ? "captured" : status === "cancelled" ? "cancelled" : status === "requested" ? "pending" : "authorized",
        vehicle: driver?.vehicle ?? null,
        parcel: parcel ? {
          tier: pick(["small", "medium", "large"]), recipient_name: pick(RIDER_NAMES), pod_method: done ? pick(["code", "photo"]) : null,
          picked_up_at: started ? iso(started) : null, delivered_at: completed ? iso(completed) : null,
        } : null,
        meter: !parcel && done ? {
          distance_m: dist, wait_seconds: wait, source: "device",
          device: { distance_m: dist, wait_seconds: wait }, trail: { distance_m: Math.round(dist * (0.97 + rand() * 0.05)), wait_seconds: wait },
        } : null,
        distance_m: dist, wait_seconds: wait,
        receipt_number: done ? 10_000 + n : null,
        trail: started ? { points: Math.round(dist / 40), first_at: iso(started), last_at: completed ? iso(completed) : iso(NOW) } : { points: 0, first_at: null, last_at: null },
        fee_cents: done ? Math.round(pretax * 0.25) : 0,
        tip_cents: tip,
      });
      if (done || status === "cancelled") {
        rider.trips += 1;
        if (status === "cancelled") rider.cancelled += 1;
        rider.charged_cents += done ? fare + tip : 0;
        rider.last_trip_at = iso(req);
      }
    }
  }
  return out.sort((a, b) => b.requested_at.localeCompare(a.requested_at)); // newest first
}

export const trips: DemoTrip[] = makeTrips();

/* ---------------------------------------------------------------- Driver documents and cars */

const PERMIT_TYPES = ["Permis de conduire classe 4C (SAAQ)", "Attestation d’antécédents judiciaires", "Formation chauffeur de taxi (CTQ)", "Preuve d’assurance du véhicule", "Inspection mécanique SAAQ", "Immatriculation du véhicule"];

export const permits: (PendingPermit & { status: "pending" | "verified" | "rejected" })[] = [
  ...[0, 1].map((k) => ({ d: drivers[11]!, k: k + 2 })),
  ...[0, 1, 2, 3].map((k) => ({ d: drivers[12]!, k })),
].map(({ d, k }, i) => ({
  id: uuid("b0", i + 1),
  driver_id: d.id, driver_name: d.full_name,
  jurisdiction_code: "CA-QC",
  permit_type: PERMIT_TYPES[k]!,
  expires_at: k === 1 ? null : new Date(NOW + (200 + i * 40) * DAY).toISOString().slice(0, 10),
  created_at: iso(NOW - (i + 1) * 5 * 3600_000),
  has_document: true,
  content_type: i === 3 ? "application/pdf" : "image/svg+xml",
  review_note: null,
  status: "pending" as const,
}));

export const vehicles: { vehicle: DriverVehicle; driver_id: string | null; driver_name: string | null; licence_file_number: string | null }[] =
  drivers.filter((d) => d.driver_class === "taxi_and_delivery").map((d, i) => ({
    vehicle: {
      id: uuid("c0", i + 1), owner_name: d.full_name!, owner_contact: d.phone, owner_identifier: i % 3 === 0 ? "NEQ 1178452210" : null,
      registration_record_number: `QC-${880_100 + i}`, plate: d.vehicle!.plate, vin: `2T1BURHE0KC${String(240_000 + i * 731).padStart(6, "0")}`,
      make: d.vehicle!.make, model: d.vehicle!.model, model_year: 2019 + (i % 6), odometer_km: 40_000 + i * 11_500,
      category: d.vehicle_type === "minivan" ? "adapted" : "sedan", has_taximeter: false, has_domelight: true,
      engine_type: /EV|Ioniq/.test(d.vehicle!.model) ? "electric" : /Hybride|Prius/.test(d.vehicle!.model) ? "hybrid" : "gasoline",
      low_emission: /EV|Ioniq|Hybride|Prius/.test(d.vehicle!.model),
      status: d.status === "pending_review" ? "pending" : "registered", registered_at: d.status === "pending_review" ? null : d.created_at, struck_off_at: null,
    },
    driver_id: d.id, driver_name: d.full_name, licence_file_number: d.status === "pending_review" ? null : `T${4_412_000 + i * 17}`,
  }));

/* ---------------------------------------------------------------- Markets */

export const markets: AdminMarket[] = [
  {
    id: uuid("e0", 1), market: "CA-QC", jurisdiction_name: "Québec", version: 4, effective_from: iso(NOW - 2 * DAY),
    brand: { name: "Pro Taxi", tagline_fr: "Le taxi de Gatineau", tagline_en: "Gatineau’s taxi", powered_by: true, logo_url: null, color: "#F5B800" },
    platform_fee: { taxi: { rate: 0.25, flat_cents: 0 }, parcel: { rate: 0.25, flat_cents: 0 }, placeholder: false },
    receipt: { show_operator: true },
    tax: { remitter: "agent", default_remitter: "agent", in_force: "agent" },
    parcel: { express_rate: 0.3 },
    inspection: { required: true, valid_hours: 24 },
    rider_alerts: { nearby_m: 400 },
    dispatch: { offer_timeout_sec: 40, chain_enabled: true, chain_radius_m: null, out_of_city_cents: null },
    pickup_rules: { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5, max_stops: 3, max_taxis: 3 },
    scheduling: { lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 },
    driver_tax_exceptions: 1,
    operator: { code: "PROTAXI", legal_name: "Pro Taxi Gatineau inc.", display_name: "Pro Taxi", gst_hst_number: "123456789 RT0001", qst_number: "1234567890 TQ0001", neq: "1170000000", ctq_number: "R-000000-0", address: "123, rue Principale, Gatineau (Québec) J8X 0A0", logo_url: null, services: ["taxi", "parcel"] },
    parcel_operator: null,
  },
  {
    id: uuid("e0", 2), market: "CA-ON-OTTAWA", jurisdiction_name: "Ottawa", version: 1, effective_from: iso(NOW - 30 * DAY),
    brand: { name: "TransPo", tagline_fr: null, tagline_en: null, powered_by: false, logo_url: null, color: "#1E40AF" },
    platform_fee: { taxi: { rate: 0.2, flat_cents: 0 }, parcel: { rate: 0.2, flat_cents: 0 }, placeholder: true },
    receipt: { show_operator: false },
    tax: { remitter: null, default_remitter: "driver", in_force: "driver" },
    parcel: { express_rate: 0.3 },
    inspection: { required: false, valid_hours: 24 },
    rider_alerts: { nearby_m: 400 },
    dispatch: { offer_timeout_sec: 40, chain_enabled: true, chain_radius_m: null, out_of_city_cents: null },
    pickup_rules: { delay_warn_min: 12, delay_alert_min: 15, no_show_wait_min: 5, max_stops: 3, max_taxis: 3 },
    scheduling: { lead_min: 60, min_ahead_min: 60, max_days: 30, reminder_min: 90, arrive_buffer_min: 30 },
    driver_tax_exceptions: 0,
    operator: null,
  },
];

export const changes: SettingsChange[] = [
  { id: uuid("90", 1), changed_at: iso(NOW - 2 * DAY), changed_by: "staff-1", changed_by_name: "Georges", area: "platform_fee", target: "CA-QC", before: { taxi: { rate: 0.2, flat_cents: 0 }, parcel: { rate: 0.2, flat_cents: 0 } }, after: { taxi: { rate: 0.25, flat_cents: 0 }, parcel: { rate: 0.25, flat_cents: 0 } }, reason: "Entente avec Pro Taxi" },
  { id: uuid("90", 2), changed_at: iso(NOW - 2 * DAY + 600_000), changed_by: "staff-1", changed_by_name: "Georges", area: "parcel", target: "CA-QC", before: { express_rate: 0 }, after: { express_rate: 0.3 }, reason: "Livraison express +30 %" },
  { id: uuid("90", 3), changed_at: iso(NOW - 5 * DAY), changed_by: "staff-1", changed_by_name: "Georges", area: "brand", target: "CA-QC", before: { name: "TransPo" }, after: { name: "Pro Taxi", powered_by: true }, reason: "Marque Pro Taxi au Québec" },
  { id: uuid("90", 4), changed_at: iso(NOW - 9 * DAY), changed_by: "staff-1", changed_by_name: "Georges", area: "tariff", target: uuid("f0", 1), before: { per_km_cents: 200 }, after: { per_km_cents: 205 }, reason: "Tarif CTQ" },
];

/** A made-up document picture for the review screen. */
export function permitPicture(p: PendingPermit) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560" viewBox="0 0 900 560">
  <rect width="900" height="560" rx="28" fill="#F8FAFC"/><rect width="900" height="110" rx="28" fill="#0C162F"/><rect y="80" width="900" height="30" fill="#0C162F"/>
  <text x="40" y="70" font-family="Arial" font-size="34" font-weight="700" fill="#fff">Québec</text>
  <text x="860" y="70" text-anchor="end" font-family="Arial" font-size="22" fill="#93C5FD">DOCUMENT DE DÉMONSTRATION</text>
  <rect x="40" y="150" width="220" height="280" rx="14" fill="#CBD5E1"/><circle cx="150" cy="250" r="56" fill="#94A3B8"/><rect x="80" y="320" width="140" height="80" rx="40" fill="#94A3B8"/>
  <text x="300" y="185" font-family="Arial" font-size="20" fill="#64748B">${esc(p.permit_type)}</text>
  <text x="300" y="240" font-family="Arial" font-size="38" font-weight="700" fill="#0F172A">${esc(p.driver_name ?? "")}</text>
  <text x="300" y="300" font-family="Arial" font-size="22" fill="#334155">N° ${p.id.slice(0, 8).toUpperCase()}</text>
  <text x="300" y="345" font-family="Arial" font-size="22" fill="#334155">Expire : ${p.expires_at ?? "—"}</text>
  <text x="40" y="510" font-family="Arial" font-size="18" fill="#DC2626">Exemple fictif · données de démonstration TransPo</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
function esc(s: string) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
