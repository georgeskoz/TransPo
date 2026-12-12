"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Account } from "@transpo/client";
import { adminClient } from "./api";
import { useLang } from "./i18n";
import { canOpen } from "./access";

/** Pages anyone may open: account deletion for riders and drivers without the app, legal documents. */
export function isPublicPage(path: string) {
  return path === "/delete-account" || path === "/legal" || path.startsWith("/legal/");
}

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

  const onLogin = path === "/login" || isPublicPage(path);
  useEffect(() => {
    if (account === null && !onLogin) router.replace(`/login?next=${encodeURIComponent(path)}`);
    // A temporary password from a super admin: nothing else opens until they choose their own.
    else if (account?.must_change_password && !onLogin && path !== "/password") router.replace(`/password?next=${encodeURIComponent(path)}`);
    // Finance and dispatch staff only open their pages.
    else if (account && !onLogin && !canOpen(account.staff_role, path)) router.replace("/");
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
  const who = account.full_name ?? account.username ?? account.email ?? account.phone ?? "";
  const initials = who.split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return (
    <span className="account">
      <span className="avatar" aria-hidden>{initials}</span>
      <span className="who" title={account.staff_role ?? ""}>{account.username ?? account.email ?? account.phone}</span>
      <button className="secondary" onClick={() => adminClient().auth.signOut()}>{t.nav.signOut}</button>
    </span>
  );
}

/** The signed-in staff member's role (null while loading or signed out). */
export function useStaffRole() {
  const [role, setRole] = useState<Account["staff_role"]>(null);
  useEffect(() => {
    const read = () => Promise.resolve(adminClient().auth.restore()).then((s) => setRole(s?.user.staff_role ?? null)).catch(() => setRole(null));
    read();
    window.addEventListener("transpo-session", read);
    return () => window.removeEventListener("transpo-session", read);
  }, []);
  return role;
}
