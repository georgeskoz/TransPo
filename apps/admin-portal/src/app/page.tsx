"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { AdminTripRow, OpsCheckStatus, OpsReport } from "@transpo/client";
import { adminClient } from "./api";
import { errorText, money } from "@transpo/client";
import { tag, useLang } from "./i18n";
import { Icon } from "./shell";

const DOT: Record<OpsCheckStatus, string> = { ok: "#1a7f37", warn: "#b26a00", fail: "#c62828" };

function SystemHealth() {
  const { lang, t } = useLang();
  const h = t.home;
  const [report, setReport] = useState<OpsReport>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const load = () => adminClient().admin.ops().then((r) => { setReport(r); setError(undefined); }).catch((e) => setError(errorText(e, lang)));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [lang]);
  if (error) return <p className="sub">{h.unavailable(error)}</p>;
  if (!report) return <p className="sub">{h.checking}</p>;
  return (
    <div className="card">
      <div className="card-head"><h2>{h.systemStatus}</h2><strong style={{ color: DOT[report.status] }}>{h.status[report.status]}</strong></div>
      <table>
        <tbody>
          {report.checks.map((c) => (
            <tr key={c.name} title={c.detail}>
              <td><span style={{ color: DOT[c.status] }}>●</span> {h.checks[c.name] ?? c.name}</td>
              <td style={{ textAlign: "right" }}>{c.value ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub" style={{ margin: "10px 0 0", fontSize: 13 }}>{h.updated(new Date(report.at).toLocaleTimeString(tag(lang)))}</p>
    </div>
  );
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

interface Numbers {
  today: AdminTripRow[]; active: AdminTripRow[]; latest: AdminTripRow[];
  drivers: number; docs: number; disputes: number; feeCents: number; feeTrips: number;
}

/** Today at a glance: what ran, what is running, what is waiting for staff, and the system status. */
export default function Home() {
  const { lang, t } = useLang();
  const d = t.dash;
  const [n, setN] = useState<Numbers>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState<string>();

  useEffect(() => {
    const api = adminClient();
    api.auth.restore().then((s) => setName(s?.user.full_name?.split(" ")[0] ?? undefined)).catch(() => undefined);
    const day = localDate();
    const load = () => Promise.all([
      api.admin.trips({ from: day, to: day, limit: 200 }),
      api.admin.trips({ status: "active", limit: 50 }),
      api.admin.trips({ limit: 8 }),
      api.admin.drivers("pending_review"),
      api.admin.pendingPermits(),
      api.admin.disputes(),
      api.admin.platformFees(day.slice(0, 7)).catch(() => null),
    ]).then(([today, active, latest, drivers, docs, disputes, fees]) => {
      setN({
        today: today.trips, active: active.trips, latest: latest.trips, drivers: drivers.length, docs: docs.length,
        disputes: disputes.length, feeCents: fees?.total.fee_net_cents ?? 0, feeTrips: fees?.total.trips ?? 0,
      });
      setError(undefined);
    }).catch((e) => setError(errorText(e, lang)));
    void load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [lang]);

  const $ = (c: number) => money(c, lang);
  const time = (s: string) => new Date(s).toLocaleTimeString(tag(lang), { hour: "2-digit", minute: "2-digit" });
  const done = n?.today.filter((x) => x.status === "completed") ?? [];
  const todo = n ? [
    n.drivers ? { href: "/drivers", text: d.todoDrivers(n.drivers) } : null,
    n.docs ? { href: "/permits", text: d.todoDocs(n.docs) } : null,
    n.disputes ? { href: "/trips?f=disputed", text: d.todoDisputes(n.disputes) } : null,
  ].filter((x): x is { href: string; text: string } => !!x) : [];

  const tripRows = (rows: AdminTripRow[]) => rows.map((r) => (
    <tr key={r.id}>
      <td>{time(r.requested_at)}</td>
      <td><Link href={`/trips?id=${r.id}`}><code>{r.id.slice(0, 8)}</code></Link><br /><span className="sub">{r.service_type === "taxi" ? t.common.taxi : t.common.parcelShort}</span></td>
      <td>{r.pickup_address ?? "—"}<br /><span className="sub">→ {r.dropoff_address ?? "—"}</span></td>
      <td>{r.driver_name ?? "—"}</td>
      <td><span className={`status ${r.status}`}>{t.trips.status[r.status] ?? r.status}</span></td>
    </tr>
  ));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{name ? d.hello(name) : t.nav.home}</h1>
          <p className="sub">{d.today} · {new Date().toLocaleDateString(tag(lang), { weekday: "long", day: "numeric", month: "long" })}</p>
        </div>
      </div>
      {error ? <div className="banner danger">{t.common.api} : {error}</div> : null}

      <div className="kpis">
        <Link href={`/trips?from=${localDate()}`} className="kpi dark">
          <div className="label"><Icon name="trips" /> {d.tripsToday}</div>
          <div className="value">{n ? done.length : "…"}</div>
          <div className="hint">{n ? d.tripsTodayHint(done.filter((x) => x.service_type === "parcel").length, $(done.reduce((s, x) => s + (x.charged_cents ?? 0), 0))) : " "}</div>
        </Link>
        <Link href="/trips?f=active" className="kpi">
          <div className="label"><Icon name="home" /> {d.active}</div>
          <div className="value">{n ? n.active.length : "…"}</div>
          <div className="hint">{n ? d.activeHint(n.active.filter((x) => x.status === "requested").length) : " "}</div>
        </Link>
        <Link href="/drivers" className={`kpi${n?.drivers ? " alert" : ""}`}>
          <div className="label"><Icon name="driver" /> {d.driversWaiting}</div>
          <div className="value">{n ? n.drivers : "…"}</div>
          <div className="hint">{d.driversHint}</div>
        </Link>
        <Link href="/permits" className={`kpi${n?.docs ? " alert" : ""}`}>
          <div className="label"><Icon name="doc" /> {d.docsWaiting}</div>
          <div className="value">{n ? n.docs : "…"}</div>
          <div className="hint">{d.docsHint}</div>
        </Link>
        <Link href="/fees" className="kpi">
          <div className="label"><Icon name="percent" /> {d.feesMonth}</div>
          <div className="value">{n ? $(n.feeCents) : "…"}</div>
          <div className="hint">{n ? d.feesHint(n.feeTrips) : " "}</div>
        </Link>
      </div>

      <div className="two">
        <div>
          <div className="card">
            <div className="card-head"><h2>{d.activeTitle}</h2><span style={{ display: "flex", gap: 14 }}><Link href="/live">{d.onMap}</Link><Link href="/trips?f=active">{d.seeAll}</Link></span></div>
            <table><tbody>
              {n ? tripRows(n.active) : null}
              {n && n.active.length === 0 ? <tr><td>{d.noActive}</td></tr> : null}
              {!n && !error ? <tr><td>{t.common.loading}</td></tr> : null}
            </tbody></table>
          </div>
          <div className="card">
            <div className="card-head"><h2>{d.latestTitle}</h2><Link href="/trips">{d.seeAll}</Link></div>
            <table><tbody>{n ? tripRows(n.latest) : null}</tbody></table>
          </div>
        </div>
        <div>
          <div className="card">
            <div className="card-head"><h2>{d.todo}</h2></div>
            {n && todo.length === 0 ? <p className="sub" style={{ margin: 0 }}>{d.nothingToDo}</p> : null}
            <ul className="todo">
              {todo.map((x) => <li key={x.href}><Link href={x.href}><span className="dot" /> {x.text}</Link></li>)}
            </ul>
          </div>
          <SystemHealth />
        </div>
      </div>
    </>
  );
}
