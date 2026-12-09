import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { AccountBox, AuthGuard } from "./auth-guard";

export const metadata: Metadata = {
  title: "TransPo Admin",
  description: "Tariffs, taxes, onboarding and driver permit review",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <header className="top">
          <strong>TransPo · Admin</strong>
          <nav>
            <Link href="/">Tableau de bord</Link>
            <Link href="/tariffs">Tarifs</Link>
            <Link href="/drivers">Chauffeurs</Link>
            <Link href="/permits">Permis à vérifier</Link>
            <Link href="/payments">Paiements</Link>
            <Link href="/quebec">Québec</Link>
          </nav>
          <AccountBox />
        </header>
        <main><AuthGuard>{children}</AuthGuard></main>
      </body>
    </html>
  );
}
