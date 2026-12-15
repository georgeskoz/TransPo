"use client";
import { useState } from "react";
import { driverNumber, errorText, type AdminDriverProfile, type DriverProfilePatch, type DriverVehicle, type StaffVehicleInput } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";

type Problem = { code?: string; detail?: string };

/** Turns an API refusal into a line staff can act on. */
function useProblem() {
  const { lang, t } = useLang();
  const e = t.driver.edit;
  return (err: unknown) => {
    const p = err as Problem;
    if (p.code === "taxi_not_possible") return e.taxiNotPossible;
    if (p.code === "unknown_area") return e.unknownArea;
    if (p.code === "fleet_number_taken") return e.fleetTaken(p.detail ?? "");
    if (p.code === "vehicle_already_registered") return e.vinTaken;
    if ((p.code === "invalid_profile" || p.code === "invalid_vehicle") && p.detail) {
      return e.invalid(p.detail.split(", ").map((f) => e.fields[f] ?? f).join(", "));
    }
    return t.common.error(errorText(err, lang));
  };
}

/** Staff correct a driver's profile, before or after approval. Only changed fields are sent; each goes in the history. */
export function ProfileEditor({ p, onDone, onCancel }: { p: AdminDriverProfile; onDone: (msg: string) => void; onCancel: () => void }) {
  const { t } = useLang();
  const x = t.driver;
  const e = x.edit;
  const problem = useProblem();
  const d = p.driver;
  const start = {
    fleet_number: d.fleet_number != null ? driverNumber(d.fleet_number)! : "",
    full_name: d.full_name ?? "", locale: d.locale as "fr-CA" | "en-CA", home_jurisdiction: d.home_jurisdiction ?? "",
    driver_class: d.driver_class, vehicle_type: d.vehicle_type as NonNullable<DriverProfilePatch["vehicle_type"]>, taxi_approved: d.taxi_approved,
    in_register: !!d.registered_at && !d.struck_off_at, conditions_checked: !!d.conditions_verified_at,
    licence_file_number: d.licence_file_number ?? "", gst_hst_number: d.gst_hst_number ?? "", qst_number: d.qst_number ?? "",
  };
  const [f, setF] = useState(start);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const taxiPossible = f.driver_class === "taxi_and_delivery" && !["ebike_scooter", "bicycle"].includes(f.vehicle_type);

  async function save() {
    const patch: Record<string, unknown> = {};
    for (const k of Object.keys(f) as (keyof typeof f)[]) {
      if (f[k] === start[k]) continue;
      const v = f[k];
      patch[k] = typeof v === "string" && k !== "full_name" ? (v.trim() || null) : v;
    }
    if ("fleet_number" in patch) {
      const n = String(f.fleet_number).trim().replace(/^#/, "");
      if (!/^\d{1,4}$/.test(n)) return setErr(e.fleetInvalid);
      patch.fleet_number = Number(n);
    }
    if (!taxiPossible && f.taxi_approved) patch.taxi_approved = false;
    if (!Object.keys(patch).length) return onDone(e.unchanged);
    if (reason.trim()) patch.reason = reason.trim();
    setBusy(true); setErr(undefined);
    try {
      const r = await adminClient().admin.updateDriverProfile(d.id, patch as DriverProfilePatch);
      onDone(r.unchanged ? e.unchanged : e.saved);
    } catch (ex) { setErr(problem(ex)); } finally { setBusy(false); }
  }

  const text = (k: "full_name" | "licence_file_number" | "gst_hst_number" | "qst_number", label: string, ph?: string) => (
    <div className="field"><label htmlFor={`pf-${k}`}>{label}</label>
      <input id={`pf-${k}`} value={f[k]} placeholder={ph} onChange={(ev) => set(k, ev.target.value)} /></div>
  );
  const check = (k: "taxi_approved" | "in_register" | "conditions_checked", label: string, disabled = false) => (
    <div className="field"><label style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--ink)" }}>
      <input type="checkbox" checked={f[k] && !disabled} disabled={disabled} onChange={(ev) => set(k, ev.target.checked)} />{label}</label></div>
  );

  return (
    <div>
      {err ? <div className="banner danger">{err}</div> : null}
      <div className="field"><label htmlFor="pf-fleet">{x.driverId}</label>
        <input id="pf-fleet" inputMode="numeric" value={f.fleet_number} placeholder="07" onChange={(ev) => set("fleet_number", ev.target.value)} style={{ maxWidth: 120 }} />
        <p className="sub" style={{ margin: "4px 0 0" }}>{e.fleetHint}</p></div>
      {text("full_name", e.name)}
      <div className="field"><label htmlFor="pf-locale">{x.language}</label>
        <select id="pf-locale" value={f.locale} onChange={(ev) => set("locale", ev.target.value as "fr-CA" | "en-CA")}>
          {(["fr-CA", "en-CA"] as const).map((l) => <option key={l} value={l}>{x.languages[l]}</option>)}
        </select></div>
      <div className="field"><label htmlFor="pf-area">{x.homeArea}</label>
        <select id="pf-area" value={f.home_jurisdiction} onChange={(ev) => set("home_jurisdiction", ev.target.value)}>
          <option value="">{e.noArea}</option>
          {(p.areas ?? []).map((a) => <option key={a.code} value={a.code}>{a.name} ({a.code})</option>)}
          {f.home_jurisdiction && !(p.areas ?? []).some((a) => a.code === f.home_jurisdiction) ? <option value={f.home_jurisdiction}>{f.home_jurisdiction}</option> : null}
        </select></div>
      <div className="field"><label htmlFor="pf-class">{x.driverClass}</label>
        <select id="pf-class" value={f.driver_class} onChange={(ev) => set("driver_class", ev.target.value as typeof f.driver_class)}>
          {(["taxi_and_delivery", "delivery_only"] as const).map((c) => <option key={c} value={c}>{t.drivers.class[c]}</option>)}
        </select></div>
      <div className="field"><label htmlFor="pf-vehicle">{x.vehicleType}</label>
        <select id="pf-vehicle" value={f.vehicle_type} onChange={(ev) => set("vehicle_type", ev.target.value as typeof f.vehicle_type)}>
          {(["car", "suv_van", "ebike_scooter", "bicycle"] as const).map((v) => <option key={v} value={v}>{x.vehicleTypes[v]}</option>)}
        </select></div>
      {check("taxi_approved", x.taxiApproved, !taxiPossible)}
      {!taxiPossible ? <p className="sub" style={{ marginTop: -6 }}>{e.taxiNotPossible}</p> : null}
      {check("in_register", e.inRegister)}
      {check("conditions_checked", e.conditionsChecked)}
      <p className="sub" style={{ marginTop: -6 }}>{e.registerHint}</p>
      {text("licence_file_number", x.licence)}
      {text("gst_hst_number", x.gst, "123456789RT0001")}
      {text("qst_number", x.qst, "1234567890TQ0001")}
      <div className="field"><label htmlFor="pf-reason">{e.reason}</label>
        <input id="pf-reason" value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} /></div>
      <div className="row" style={{ gap: 8 }}>
        <button disabled={busy} onClick={save}>{e.save}</button>
        <button disabled={busy} className="secondary" onClick={onCancel}>{e.cancel}</button>
      </div>
    </div>
  );
}

/** Staff enter or correct the driver's car. A car already in the register stays registered. */
export function VehicleEditor({ driverId, vehicle, onDone, onCancel }: { driverId: string; vehicle: DriverVehicle | null; onDone: (msg: string) => void; onCancel: () => void }) {
  const { t } = useLang();
  const x = t.driver;
  const e = x.edit;
  const problem = useProblem();
  const v = vehicle;
  const [f, setF] = useState({
    make: v?.make ?? "", model: v?.model ?? "", model_year: v?.model_year ? String(v.model_year) : "", plate: v?.plate ?? "",
    colour: v?.colour ?? "", category: v?.category ?? "sedan", vin: v?.vin ?? "", engine_type: v?.engine_type ?? "gasoline",
    owner_name: v?.owner_name ?? "", owner_contact: v?.owner_contact ?? "", owner_identifier: v?.owner_identifier ?? "",
    registration_record_number: v?.registration_record_number ?? "", odometer_km: v?.odometer_km != null ? String(v.odometer_km) : "",
    has_taximeter: v?.has_taximeter ?? false, has_domelight: v?.has_domelight ?? false,
  });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((s) => ({ ...s, [k]: val }));

  async function save() {
    const opt = (s: string) => s.trim() || undefined;
    const body: StaffVehicleInput = {
      make: f.make.trim(), model: f.model.trim(), model_year: Number(f.model_year), plate: f.plate.trim(), colour: f.colour.trim() || null,
      category: f.category as DriverVehicle["category"], vin: f.vin.trim(), engine_type: f.engine_type as DriverVehicle["engine_type"],
      owner_name: f.owner_name.trim(), owner_contact: opt(f.owner_contact), owner_identifier: opt(f.owner_identifier),
      registration_record_number: opt(f.registration_record_number), odometer_km: f.odometer_km.trim() ? Number(f.odometer_km) : undefined,
      has_taximeter: f.has_taximeter, has_domelight: f.has_domelight, reason: opt(reason),
    };
    setBusy(true); setErr(undefined);
    try {
      const r = await adminClient().admin.updateDriverVehicle(driverId, body);
      onDone("unchanged" in r && r.unchanged ? e.unchanged : e.carSaved);
    } catch (ex) { setErr(problem(ex)); } finally { setBusy(false); }
  }

  const text = (k: "make" | "model" | "model_year" | "plate" | "colour" | "vin" | "owner_name" | "owner_contact" | "owner_identifier" | "registration_record_number" | "odometer_km", label: string, numeric = false) => (
    <div className="field"><label htmlFor={`vf-${k}`}>{label}</label>
      <input id={`vf-${k}`} value={f[k]} inputMode={numeric ? "numeric" : undefined} onChange={(ev) => set(k, ev.target.value)} /></div>
  );
  const check = (k: "has_taximeter" | "has_domelight", label: string) => (
    <div className="field"><label style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--ink)" }}>
      <input type="checkbox" checked={f[k]} onChange={(ev) => set(k, ev.target.checked)} />{label}</label></div>
  );

  return (
    <div>
      {err ? <div className="banner danger">{err}</div> : null}
      <p className="sub" style={{ marginTop: 0 }}>{e.carHint}</p>
      {text("make", e.make)}
      {text("model", e.model)}
      {text("model_year", x.carDetails.year, true)}
      {text("plate", x.plate)}
      {text("colour", e.colour)}
      <div className="field"><label htmlFor="vf-category">{x.carDetails.category}</label>
        <select id="vf-category" value={f.category} onChange={(ev) => set("category", ev.target.value as typeof f.category)}>
          {(["sedan", "adapted", "accessible", "limousine"] as const).map((c) => <option key={c} value={c}>{x.categories[c]}</option>)}
        </select></div>
      {text("vin", x.vin)}
      <div className="field"><label htmlFor="vf-engine">{x.carDetails.engine}</label>
        <select id="vf-engine" value={f.engine_type} onChange={(ev) => set("engine_type", ev.target.value as typeof f.engine_type)}>
          {(["electric", "plug_in_hybrid", "hybrid", "gasoline", "diesel", "other"] as const).map((c) => <option key={c} value={c}>{x.engines[c]}</option>)}
        </select></div>
      {text("owner_name", x.owner)}
      {text("owner_contact", x.carDetails.ownerContact)}
      {text("owner_identifier", x.carDetails.ownerId)}
      {text("registration_record_number", x.carDetails.registrationNo)}
      {text("odometer_km", x.carDetails.odometer, true)}
      {check("has_taximeter", x.carDetails.taximeter)}
      {check("has_domelight", x.carDetails.domelight)}
      <div className="field"><label htmlFor="vf-reason">{e.reason}</label>
        <input id="vf-reason" value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} /></div>
      <div className="row" style={{ gap: 8 }}>
        <button disabled={busy} onClick={save}>{e.save}</button>
        <button disabled={busy} className="secondary" onClick={onCancel}>{e.cancel}</button>
      </div>
    </div>
  );
}
