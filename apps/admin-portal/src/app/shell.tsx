"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { adminClient } from "./api";
import { AccountBox, isPublicPage, useStaffRole } from "./auth-guard";
import { canOpen } from "./access";
import { LangPill, useLang } from "./i18n";
import { DEMO_MODE } from "../demo/mode";

type IconName = "flag" | "star" | "ledger" | "bank" | "map" | "key" | "home" | "trips" | "box" | "people" | "driver" | "doc" | "card" | "percent" | "shield" | "meter" | "gear" | "calendar";

/** Line icons (24px grid, stroke = currentColor). */
const PATHS: Record<IconName, string> = {
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  calendar: "M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14H4zM4 10h16M8 3v4M16 3v4M12 14v3l2 1",
  ledger: "M5 3h12a2 2 0 0 1 2 2v16H7a2 2 0 0 1-2-2zM5 19a2 2 0 0 1 2-2h12M9 7h6M9 11h6",
  bank: "M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18",
  map: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  key: "M15 7a4 4 0 1 1-3.9 4.9L4 19v2h3v-2h2v-2h2l1.1-1.1A4 4 0 0 1 15 7zm1 2h.01",
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  trips: "M5 17h14M6 17l1.5-6h9L18 17M8 11l1-4h6l1 4M7 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm10 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  box: "M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M17 11a3 3 0 1 0 0-6M22 21v-1a5 5 0 0 0-4-4.9",
  driver: "M4 5h16v14H4zM8 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.5 16a3 3 0 0 1 5 0M13 9h4M13 13h4",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 14l2 2 4-4",
  card: "M3 6h18v12H3zM3 10h18M7 15h4",
  percent: "M19 5L5 19M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm10 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  meter: "M4 15a8 8 0 1 1 16 0M12 15l4-5M4 19h16",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Counts shown next to "Drivers" and "Documents" so waiting work is seen from every page. */
function useWaiting(path: string) {
  const [w, setW] = useState<{ drivers: number; docs: number }>();
  useEffect(() => {
    const api = adminClient().admin;
    Promise.all([api.drivers("pending_review"), api.pendingPermits()])
      .then(([d, p]) => setW({ drivers: d.length, docs: p.length }))
      .catch(() => setW(undefined));
  }, [path]);
  return w;
}

/** New ride reports nobody has looked at yet, shown next to "Reports". */
function useOpenReports(path: string) {
  const [n, setN] = useState<number>();
  useEffect(() => { adminClient().admin.tripReports().then((r) => setN(r.open)).catch(() => setN(undefined)); }, [path]);
  return n;
}

function Nav({ onPick }: { onPick: () => void }) {
  const { t } = useLang();
  const n = t.nav, g = t.groups;
  const path = usePathname();
  const service = useSearchParams().get("s");
  const waiting = useWaiting(path);
  const reports = useOpenReports(path);
  const role = useStaffRole();
  const all: { title: string; items: { href: string; label: string; icon: IconName; on: boolean; count?: number }[] }[] = [
    { title: g.ops, items: [
      { href: "/", label: n.home, icon: "home", on: path === "/" },
      { href: "/live", label: n.live, icon: "map", on: path === "/live" },
      { href: "/trips", label: n.trips, icon: "trips", on: path === "/trips" && service !== "parcel" },
      { href: "/scheduled", label: n.scheduled, icon: "calendar", on: path === "/scheduled" },
      { href: "/trips?s=parcel", label: n.deliveries, icon: "box", on: path === "/trips" && service === "parcel" },
      { href: "/people", label: n.people, icon: "people", on: path === "/people" },
      { href: "/ratings", label: n.ratings, icon: "star", on: path === "/ratings" },
      { href: "/reports", label: n.reports, icon: "flag", on: path === "/reports", count: reports },
    ] },
    { title: g.drivers, items: [
      { href: "/drivers", label: n.drivers, icon: "driver", on: path === "/drivers" || path === "/driver", count: waiting?.drivers },
      { href: "/permits", label: n.permits, icon: "doc", on: path === "/permits", count: waiting?.docs },
      { href: "/inspections", label: n.inspections, icon: "shield", on: path === "/inspections" },
    ] },
    { title: g.money, items: [
      { href: "/accounting", label: n.accounting, icon: "ledger", on: path === "/accounting" },
      { href: "/payments", label: n.payments, icon: "card", on: path === "/payments" },
      { href: "/payouts", label: n.payouts, icon: "bank", on: path === "/payouts" },
      { href: "/fees", label: n.fees, icon: "percent", on: path === "/fees" },
      { href: "/business", label: n.business, icon: "people", on: path === "/business" },
      { href: "/promos", label: n.promos, icon: "percent", on: path === "/promos" },
    ] },
    { title: g.compliance, items: [{ href: "/quebec", label: n.quebec, icon: "shield", on: path === "/quebec" }] },
    { title: g.setup, items: [
      { href: "/tariffs", label: n.tariffs, icon: "meter", on: path === "/tariffs" },
      { href: "/settings", label: n.settings, icon: "gear", on: path === "/settings" },
      { href: "/staff", label: n.staff, icon: "key", on: path === "/staff" },
      { href: "/password", label: n.password, icon: "shield", on: path === "/password" },
    ] },
  ];
  // Finance and dispatch staff see only their pages.
  const groups = all.map((grp) => ({ ...grp, items: grp.items.filter((i) => canOpen(role, i.href)) })).filter((grp) => grp.items.length);
  return (
    <nav className="side-nav">
      {groups.map((grp) => (
        <div key={grp.title} className="side-group">
          <div className="side-title">{grp.title}</div>
          {grp.items.map((i) => (
            <Link key={i.href} href={i.href} className={i.on ? "on" : undefined} aria-current={i.on ? "page" : undefined} onClick={onPick}>
              <Icon name={i.icon} /> <span>{i.label}</span>
              {i.count ? <span className="count">{i.count}</span> : null}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

function Brand() {
  const { t } = useLang();
  return (
    <Link href="/" className="brand">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/transpo-mark.png" alt="" width={34} height={34} />
      <span><strong>TransPo</strong><small>{t.shell.portal}</small></span>
    </Link>
  );
}

export function DemoBadge() {
  const { t } = useLang();
  return DEMO_MODE ? <span className="demo-badge" title={t.shell.demoBanner}>{t.shell.demoBadge}</span> : null;
}

/**
 * The portal frame: navy side bar with the TransPo mark and the pages grouped by job, a top bar with
 * the account and FR | EN. Sign-in and the public pages (legal, account deletion) get a light frame.
 */
export function Shell({ children }: { children: React.ReactNode }) {
  const { t } = useLang();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const bare = path === "/login" || isPublicPage(path);

  if (bare) {
    return (
      <>
        {DEMO_MODE ? <div className="demo-strip" role="note">{t.shell.demoBanner}</div> : null}
        {path === "/login" ? children : (
          <>
            <header className="public-top"><Brand /><LangPill /></header>
            <main className="public-main">{children}<p className="credit">{t.shell.builtBy}</p></main>
          </>
        )}
      </>
    );
  }
  return (
    <div className={`shell${open ? " open" : ""}`}>
      <aside className="side">
        <div className="side-head"><Brand /><DemoBadge /></div>
        <Suspense><Nav onPick={() => setOpen(false)} /></Suspense>
        <div className="side-credit">{t.shell.builtBy}</div>
      </aside>
      <div className="content">
        <header className="topbar">
          <button className="secondary menu-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{t.shell.menu}</button>
          {DEMO_MODE ? <div className="demo-note" role="note" title={t.shell.demoBanner}><DemoBadge /> {t.shell.demoShort}</div> : <div style={{ flex: 1 }} />}
          <AccountBox />
          <LangPill />
        </header>
        <main>{children}</main>
      </div>
      {open ? <div className="scrim" onClick={() => setOpen(false)} /> : null}
    </div>
  );
}
