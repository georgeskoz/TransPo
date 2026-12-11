/**
 * A pretend API server for demo mode. The portal's real client sends its requests here instead of
 * the network, so every page works the same way it will against the real server. Changes (approve a
 * driver, edit a fee, refund) last until the page is reloaded.
 */
import type { AdminTripPayments, OpsReport, PlatformFeeReport, QuebecBillingStatus, QuebecReport, QuebecReportKind, Receipt } from "@transpo/client";
import { DEMO_CODE } from "./mode";
import { changes, drivers, markets, permitPicture, permits, riders, STAFF_NAME, tariffs, trips, vehicles, type DemoTrip } from "./data";

type Json = Record<string, unknown>;
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, error: string, extra: Json = {}) => ok({ error, ...extra }, status);
const later = () => new Promise((r) => setTimeout(r, 120 + Math.random() * 180));

let staffEmail = "demo@transpo.site";
const session = () => ({
  access_token: "demo", refresh_token: "demo", role: "admin", expires_in: 30 * 86_400,
  user: { id: "demo-staff", phone: null, email: staffEmail, full_name: null, locale: "fr-CA", staff_role: "admin", driver_id: null },
});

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

  // Sign-in: any email, code 123456.
  if (p === "/v1/auth/otp/start") {
    if (typeof body.email !== "string" || !body.email.includes("@")) return fail(400, "invalid_email");
    staffEmail = body.email;
    return ok({ challenge_id: "00000000-0000-4000-8000-00000000d3e0", channel: "email", expires_in: 600, resend_after: 30, dev_code: DEMO_CODE });
  }
  if (p === "/v1/auth/otp/verify") return body.code === DEMO_CODE ? ok(session()) : fail(400, "wrong_code", { attempts_left: 4 });
  if (p === "/v1/auth/refresh") return ok(session());
  if (p === "/v1/auth/logout") return ok({});
  if (p === "/v1/auth/me") return ok({ role: "admin", user: session().user });

  if (p === "/v1/admin/ops") return ok(ops());
  if (p === "/v1/admin/tariffs") return ok(tariffs);
  if ((m = /^\/v1\/admin\/tariffs\/([^/]+)$/.exec(p))) {
    const t = tariffs.find((x) => x.id === m![1]); if (!t) return fail(404, "not_found");
    const { reason, ...patch } = body;
    Object.assign(t, patch, { version: t.version + 1 });
    changes.unshift({ id: `chg-${Date.now()}`, changed_at: new Date().toISOString(), changed_by: "demo-staff", changed_by_name: STAFF_NAME, area: "tariff", target: t.id, before: null, after: patch, reason: (reason as string) ?? null });
    return ok({ id: t.id, version: t.version });
  }

  if (p === "/v1/admin/drivers") return ok(drivers.filter((d) => !q.get("status") || d.status === q.get("status")).map(({ vehicle: _v, market: _m, online: _o, ...d }) => d));
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/status$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]); if (!d) return fail(404, "not_found");
    if (body.status === "approved" && d.documents_pending > 0) return fail(409, "documents_not_reviewed");
    d.status = body.status as typeof d.status;
    if (d.status === "suspended") { d.active_mode = "off"; d.online = false; }
    d.taxi_approved = d.status === "approved" && d.driver_class !== "delivery_only" && d.documents_rejected === 0;
    return ok({ id: d.id, status: d.status, active_mode: d.active_mode, taxi_approved: d.taxi_approved });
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
    const people = [
      ...riders,
      ...drivers.map((d, i) => ({ id: `u-${d.id}`, full_name: d.full_name, phone: d.phone, email: null, locale: "fr-CA", created_at: d.created_at, disabled_at: null, deleted_at: null, driver_id: d.id, staff_role: null, trips: i % 4, last_trip_at: null, charged_cents: 0, cancelled: 0 })),
    ];
    return ok(people.filter((r) => [r.id, r.full_name, r.phone, r.email].join(" ").toLowerCase().replace(/[\s()-]/g, "").includes(s)));
  }
  if ((m = /^\/v1\/admin\/users\/([^/]+)\/delete$/.exec(p))) {
    const r = riders.find((x) => x.id === m![1]); if (r) r.deleted_at = new Date().toISOString();
    return ok({ ok: true });
  }
  if (p === "/v1/admin/payouts/retry") return ok({ retried: 0 });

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
      if (patch.tax) { const r = (patch.tax as { remitter: typeof mk.tax.remitter }).remitter; mk.tax = { ...mk.tax, remitter: r, in_force: r ?? mk.tax.default_remitter }; }
    }
    mk.version++;
    changes.unshift({ id: `chg-${Date.now()}`, changed_at: new Date().toISOString(), changed_by: "demo-staff", changed_by_name: STAFF_NAME, area: m[2] ? "platform_fee" : (Object.keys(patch)[0] as "market") ?? "market", target: mk.market, before: null, after: patch, reason: (reason as string) ?? null });
    return ok({ id: mk.id, version: mk.version, changed: Object.keys(patch) });
  }
  if ((m = /^\/v1\/admin\/operators\/([^/]+)$/.exec(p))) {
    const mk = markets.find((x) => x.operator?.code === decodeURIComponent(m![1]!)); if (!mk) return fail(404, "not_found");
    const { reason: _r, ...o } = body;
    mk.operator = { ...mk.operator!, ...(o as object) };
    return ok(mk.operator);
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
