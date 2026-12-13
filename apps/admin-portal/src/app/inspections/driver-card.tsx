"use client";
import { useCallback, useEffect, useState } from "react";
import { errorText, type DriverInspections } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";
import { InspectionHead, InspectionRow } from "./parts";

/** Driver page, Inspection tab: today's status, the rule, and every record the driver signed. */
export function DriverInspectionsCard({ driverId }: { driverId: string }) {
  const { lang, t } = useLang();
  const x = t.insp;
  const [data, setData] = useState<DriverInspections>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const load = useCallback(() => adminClient().admin.driverInspections(driverId).then(setData).catch((e) => setError(errorText(e, lang))), [driverId, lang]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="banner danger">{t.common.api} : {error}</div>;
  if (!data) return <p className="sub">{t.common.loading}</p>;
  return (
    <div className="card">
      <div className="card-head">
        <h2>{x.history}</h2>
        <span className="sub">
          {x.current} : <span className={`status ${data.status === "valid" ? "completed" : data.status === "not_required" ? "" : "cancelled"}`}>{x.status[data.status] ?? data.status}</span>
          {data.required ? ` · ${x.rule(data.valid_hours)}` : ` · ${x.notRequired}`}
        </span>
      </div>
      {notice ? <div className="banner">{notice}</div> : null}
      <table>
        <InspectionHead />
        <tbody>
          {data.history.map((r) => <InspectionRow key={r.id} r={r} onChanged={(m) => { setNotice(m); load(); }} />)}
          {data.history.length === 0 ? <tr><td colSpan={5}>{x.noHistory}</td></tr> : null}
        </tbody>
      </table>
    </div>
  );
}
