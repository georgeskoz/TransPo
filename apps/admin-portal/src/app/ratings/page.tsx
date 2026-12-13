"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { errorText, type AdminRatings } from "@transpo/client";
import { adminClient } from "../api";
import { tag, useLang } from "../i18n";

/**
 * Who needs a look: drivers and riders with a low average (last 50 ratings under 4.0, from 5 ratings),
 * and every 1-2 star rating of the last 30 days, both ways. A flag for staff only: nothing is blocked.
 */
export default function RatingsPage() {
  const { lang, t } = useLang();
  const x = t.ratings;
  const [data, setData] = useState<AdminRatings>();
  const [error, setError] = useState<string>();
  useEffect(() => { adminClient().admin.ratings().then(setData).catch((e) => setError(errorText(e, lang))); }, [lang]);
  const date = (s: string) => new Date(s).toLocaleDateString(tag(lang));
  const avg = (n: number) => `${n.toLocaleString(tag(lang), { minimumFractionDigits: 1, maximumFractionDigits: 2 })} ★`;

  return (
    <>
      <h1>{t.nav.ratings}</h1>
      <p className="sub">{x.intro}</p>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}
      {!data && !error ? <p>{t.common.loading}</p> : null}
      {data ? (
        <>
          <div className="card">
            <h2>{x.drivers}</h2>
            <table>
              <thead><tr><th>{x.cols.name}</th><th>{x.cols.average}</th><th>{x.cols.count}</th><th>{x.cols.low}</th><th>{x.cols.account}</th><th></th></tr></thead>
              <tbody>
                {data.drivers.map((d) => (
                  <tr key={d.id}>
                    <td><Link href={`/driver?id=${d.id}`}><strong>{d.full_name ?? "—"}</strong></Link><br /><span className="sub">{d.phone ?? ""}</span></td>
                    <td><span className="pill" style={{ background: "#fde2e1" }}>{avg(d.average)}</span></td>
                    <td>{d.count}</td>
                    <td>{d.low_count}</td>
                    <td>{t.drivers.status[d.status]}</td>
                    <td style={{ whiteSpace: "nowrap" }}><Link href={`/driver?id=${d.id}`}>{x.open}</Link> · <Link href={`/trips?driver=${d.id}`}>{x.trips}</Link></td>
                  </tr>
                ))}
                {data.drivers.length === 0 ? <tr><td colSpan={6}>{x.none}</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h2>{x.riders}</h2>
            <table>
              <thead><tr><th>{x.cols.name}</th><th>{x.cols.average}</th><th>{x.cols.count}</th><th>{x.cols.low}</th><th>{x.cols.account}</th><th></th></tr></thead>
              <tbody>
                {data.riders.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.full_name ?? "—"}</strong><br /><span className="sub">{r.phone ?? ""}</span></td>
                    <td><span className="pill" style={{ background: "#fde2e1" }}>{avg(r.average)}</span></td>
                    <td>{r.count}</td>
                    <td>{r.low_count}</td>
                    <td>{r.disabled_at ? x.disabled : x.active}</td>
                    <td style={{ whiteSpace: "nowrap" }}><Link href={`/trips?rider=${r.id}`}>{x.trips}</Link></td>
                  </tr>
                ))}
                {data.riders.length === 0 ? <tr><td colSpan={6}>{x.none}</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h2>{x.recent}</h2>
            <table>
              <thead><tr><th>{x.cols.date}</th><th>{x.cols.rated}</th><th>{x.cols.by}</th><th>{x.cols.stars}</th><th>{x.cols.comment}</th><th>{x.cols.trip}</th></tr></thead>
              <tbody>
                {data.recent.map((r) => (
                  <tr key={`${r.rated}-${r.trip_id}`}>
                    <td style={{ whiteSpace: "nowrap" }}>{date(r.created_at)}</td>
                    <td>{r.rated === "driver"
                      ? <>{x.ratedDriver} · <Link href={`/driver?id=${r.driver_id}`}>{r.driver_name ?? "—"}</Link></>
                      : <>{x.ratedRider} · {r.rider_name ?? "—"}</>}</td>
                    <td>{r.rated === "driver" ? r.rider_name ?? "—" : r.driver_name ?? "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{r.stars} ★</td>
                    <td>{r.comment ?? "—"}</td>
                    <td><Link href={`/trips?id=${r.trip_id}`}>{r.trip_id.slice(0, 8)}</Link></td>
                  </tr>
                ))}
                {data.recent.length === 0 ? <tr><td colSpan={6}>{x.noRecent}</td></tr> : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}
