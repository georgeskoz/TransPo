"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Account } from "@transpo/client";
import { adminClient } from "./api";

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

  const onLogin = path === "/login";
  useEffect(() => {
    if (account === null && !onLogin) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [account, onLogin, path, router]);

  if (onLogin) return <>{children}</>;
  if (!account) return <p className="sub">…</p>;
  return <>{children}</>;
}

export function AccountBox() {
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    const read = () => Promise.resolve(adminClient().auth.restore()).then((s) => setAccount(s?.user ?? null)).catch(() => setAccount(null));
    read();
    window.addEventListener("transpo-session", read);
    return () => window.removeEventListener("transpo-session", read);
  }, []);
  if (!account) return null;
  return (
    <div className="account">
      <span title={account.staff_role ?? ""}>{account.email ?? account.phone}</span>
      <button className="secondary" onClick={() => adminClient().auth.signOut()}>Déconnexion</button>
    </div>
  );
}
