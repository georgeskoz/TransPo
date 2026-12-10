"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { OpsCheckStatus, OpsReport } from "@transpo/client";
import { adminClient } from "./api";
import { errorText } from "@transpo/client";
import { tag, useLang } from "./i18n";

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
    <div className="card" style={{ marginTop: 16 }}>
      <div className="big" style={{ color: DOT[report.status] }}>{h.status[report.status]}</div>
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
      <p className="sub">{h.updated(new Date(report.at).toLocaleTimeString(tag(lang)))}</p>
    </div>
  );
}

export default function Home() {
  const { t } = useLang();
  const h = t.home;
  return (
    <>
      <h1>{t.nav.home}</h1>
      <p className="sub">{h.intro}</p>
      <div className="grid">
        <Link href="/tariffs" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">{t.nav.tariffs}</div>
          <p className="sub">{h.tariffsHint}</p>
        </Link>
        <Link href="/permits" className="card" style={{ textDecoration: "none", color: "inherit" }}>
          <div className="big">{h.permits}</div>
          <p className="sub">{h.permitsHint}</p>
        </Link>
      </div>
      <h2>{h.systemStatus}</h2>
      <SystemHealth />
    </>
  );
}
