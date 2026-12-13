"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorText, type AdminInspectionList } from "@transpo/client";
import { adminClient } from "../api";
import { useLang } from "../i18n";
import { InspectionHead, InspectionRow, useWhen } from "./parts";

/**
 * Daily vehicle inspections: approved taxi drivers who can't take taxi rides for lack of a valid inspection
 * (never done, expired, defect reported, no car), and the defect reports of the last 30 days with follow-up.
 */
export default function InspectionsPage() {
  const { lang, t } = useLang();
  const x = t.insp;
  const when = useWhen();
  const [data, setData] = useState<AdminInspectionList>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(() => adminClient().admin.inspections().then(setData).catch((e) => setError(errorText(e, lang))), [lang]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <h1>{x.title}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}
      {!data ? (error ? null : <p className="sub">{t.common.loading}</p>) : (
        <>
          <div className="card">
            <div className="card-head"><h2>{x.blocked}</h2><span className="sub">{x.blockedHint}</span></div>
            <table>
              <thead><tr><th>{x.cols.driver}</th><th>{x.cols.plate}</th><th>{x.cols.status}</th><th>{x.cols.last}</th><th>{x.cols.mode}</th></tr></thead>
              <tbody>
                {data.blocked.map((d) => (
                  <tr key={d.driver_id}>
                    <td><Link href={`/driver?id=${d.driver_id}`}>{d.full_name ?? d.phone ?? d.driver_id.slice(0, 8)}</Link></td>
                    <td>{d.plate ?? "—"}</td>
                    <td><span className={`status ${d.status === "defect" ? "cancelled" : "requested"}`}>{x.status[d.status] ?? d.status}</span></td>
                    <td>{when(d.latest_at)}</td>
                    <td>{t.driver.modes[d.active_mode] ?? d.active_mode}</td>
                  </tr>
                ))}
                {data.blocked.length === 0 ? <tr><td colSpan={5}>{x.noneBlocked}</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="card">
            <div className="card-head"><h2>{x.defects}</h2></div>
            <table>
              <InspectionHead showDriver />
              <tbody>
                {data.defects.map((r) => <InspectionRow key={r.id} r={r} showDriver onChanged={(m) => { setNotice(m); load(); }} />)}
                {data.defects.length === 0 ? <tr><td colSpan={6}>{x.noDefects}</td></tr> : null}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
