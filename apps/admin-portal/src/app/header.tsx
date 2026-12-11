"use client";
import Link from "next/link";
import { AccountBox, StaffNav } from "./auth-guard";
import { LangSwitch, useLang } from "./i18n";

export function Header() {
  const { t } = useLang();
  const n = t.nav;
  return (
    <header className="top">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/transpo-mark.png" alt="" width={30} height={30} style={{ display: "block" }} />
      <StaffNav fallback={<strong>TransPo</strong>}><strong>{n.admin}</strong></StaffNav>
      <StaffNav>
        <nav>
          <Link href="/">{n.home}</Link>
          <Link href="/tariffs">{n.tariffs}</Link>
          <Link href="/trips">{n.trips}</Link>
          <Link href="/people">{n.people}</Link>
          <Link href="/drivers">{n.drivers}</Link>
          <Link href="/permits">{n.permits}</Link>
          <Link href="/payments">{n.payments}</Link>
          <Link href="/quebec">{n.quebec}</Link>
          <Link href="/fees">{n.fees}</Link>
          <Link href="/settings">{n.settings}</Link>
        </nav>
      </StaffNav>
      <div className="account">
        <StaffNav><AccountBox /></StaffNav>
        <LangSwitch />
      </div>
    </header>
  );
}
