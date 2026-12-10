"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Account } from "@transpo/client";
import { adminClient } from "./api";
import { useLang } from "./i18n";

/** Sends anyone without a staff session to /login, and shows who is signed in. */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>();

  useEffect(() => {
    const check = () => adminClient().auth.restore().then((s) => setAccount(s?.user ?? null)).catch(() => setAccount(null));
    check();
    window.addEventListener("transpo-session", check);
    return () => window.removeEventListener("transpo-session", check);
  }, []);

  // Public pages: staff sign-in, account deletion for riders and drivers without the app, legal documents.
  const onLogin = path === "/login" || path === "/delete-account" || path === "/legal" || path.startsWith("/legal/");
  useEffect(() => {
    if (account === null && !onLogin) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [account, onLogin, path, router]);

  if (onLogin) return <>{children}</>;
  if (!account) return <p className="sub">…</p>;
  return <>{children}</>;
}

export function AccountBox() {
  const { t } = useLang();
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    const read = () => Promise.resolve(adminClient().auth.restore()).then((s) => setAccount(s?.user ?? null)).catch(() => setAccount(null));
    read();
    window.addEventListener("transpo-session", read);
    return () => window.removeEventListener("transpo-session", read);
  }, []);
  if (!account) return null;
  return (
    <span className="account">
      <span title={account.staff_role ?? ""}>{account.email ?? account.phone}</span>
      <button className="secondary" onClick={() => adminClient().auth.signOut()}>{t.nav.signOut}</button>
    </span>
  );
}

/** Staff-only header parts, hidden on the public account deletion page. */
export function StaffNav({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  return usePathname() === "/delete-account" ? <>{fallback}</> : <>{children}</>;
}
