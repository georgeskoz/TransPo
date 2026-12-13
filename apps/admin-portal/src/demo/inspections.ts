/**
 * Demo daily vehicle inspections: a few days of certifications for each Quebec taxi driver, one defect
 * report, one expired inspection and one driver who never did it.
 */
import type { AdminInspectionList, DriverInspections, InspectionRecord } from "@transpo/client";
import { applicableItems, certificateText, INSPECTION_ITEMS, INSPECTION_TEXT_VERSION, inspectionDate, type InspectionItemCode, type InspectionItemStatus } from "@transpo/onboarding";
import { drivers, STAFF_NAME, vehicles } from "./data";

const HOUR = 3_600_000;
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const taxi = drivers.filter((d) => d.market === "CA-QC" && d.status === "approved" && d.taxi_approved);
const reviews = new Map<string, { note: string | null; at: string }>();

function record(d: (typeof drivers)[number], n: number, hoursAgo: number, defect?: InspectionItemCode): InspectionRecord {
  const v = vehicles.find((x) => x.driver_id === d.id)!.vehicle;
  const at = new Date(Date.now() - hoursAgo * HOUR);
  const applies = applicableItems(v).map((i) => i.code);
  const items = Object.fromEntries(INSPECTION_ITEMS.map((i) => [i.code, !applies.includes(i.code) ? "na" : i.code === defect ? "defect" : "ok"])) as Record<InspectionItemCode, InspectionItemStatus>;
  return {
    id: `insp-${d.id.slice(0, 6)}-${n}`, driver_id: d.id, vehicle_id: v.id, driver_name: d.full_name!, plate: v.plate, operator_name: "Pro Taxi",
    result: defect ? "defects" : "passed", items: INSPECTION_ITEMS.map((i) => ({ code: i.code, status: items[i.code] })),
    defect_note: defect ? "Phare avant gauche brûlé, ampoule commandée." : null, text_version: INSPECTION_TEXT_VERSION, locale: "fr",
    certificate_text: certificateText("fr", { operator: "Pro Taxi", driverName: d.full_name!, date: inspectionDate(at, "fr"), plate: v.plate, items }),
    inspection_date: at.toISOString().slice(0, 10), certified_at: at.toISOString(), valid_until: defect ? null : new Date(at.getTime() + 24 * HOUR).toISOString(),
    review_note: null, reviewed_at: null, reviewed_by_name: null,
  };
}

/** Newest first, per driver. */
const history = new Map<string, InspectionRecord[]>(taxi.map((d, i) => {
  if (i === 5) return [d.id, []]; // never did it
  const latest = i === 2 ? record(d, 0, 3, "lights") : i === 4 ? record(d, 0, 31) : record(d, 0, 2 + i);
  return [d.id, [latest, ...[1, 2, 3, 4].map((k) => record(d, k, 24 * k + 3 + i))]];
}));

function withReview(r: InspectionRecord): InspectionRecord {
  const rv = reviews.get(r.id);
  return rv ? { ...r, review_note: rv.note, reviewed_at: rv.at, reviewed_by_name: STAFF_NAME } : r;
}

function status(d: (typeof drivers)[number]) {
  const l = history.get(d.id)?.[0];
  if (!l) return "missing" as const;
  if (l.result === "defects") return "defect" as const;
  return Date.parse(l.valid_until!) > Date.now() ? ("valid" as const) : ("expired" as const);
}

export function inspectionRoute(method: string, p: string, body: Record<string, unknown>): Response | null {
  let m: RegExpExecArray | null;
  if (p === "/v1/admin/inspections") {
    const list: AdminInspectionList = {
      blocked: taxi.filter((d) => status(d) !== "valid").map((d) => {
        const l = history.get(d.id)?.[0];
        return { driver_id: d.id, full_name: d.full_name, phone: d.phone, active_mode: status(d) === "defect" ? "offline" : d.active_mode === "both" ? "parcel" : "offline",
          plate: d.vehicle?.plate ?? null, latest_id: l?.id ?? null, latest_result: l?.result ?? null, latest_at: l?.certified_at ?? null,
          latest_valid_until: l?.valid_until ?? null, status: status(d) as "missing" | "expired" | "defect" };
      }),
      defects: [...history.values()].flat().filter((r) => r.result === "defects").map(withReview),
    };
    return ok(list);
  }
  if ((m = /^\/v1\/admin\/inspections\/([^/]+)\/review$/.exec(p)) && method === "POST") {
    const note = typeof body.note === "string" ? body.note : null;
    reviews.set(m[1]!, { note, at: new Date().toISOString() });
    return ok({ inspection_id: m[1], note, reviewed_at: new Date().toISOString() });
  }
  if ((m = /^\/v1\/admin\/drivers\/([^/]+)\/inspections$/.exec(p))) {
    const d = drivers.find((x) => x.id === m![1]);
    const required = !!d && d.market === "CA-QC" && d.driver_class === "taxi_and_delivery";
    const out: DriverInspections = {
      required, valid_hours: 24, status: !required ? "not_required" : d && history.has(d.id) ? status(d) : "missing", vehicle: null,
      history: (d ? history.get(d.id) ?? [] : []).map(withReview),
    };
    return ok(out);
  }
  return null;
}
