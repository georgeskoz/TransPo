import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { AccountBox, AuthGuard, StaffNav } from "./auth-guard";

export const metadata: Metadata = {
  title: "TransPo Admin",
  description: "Tariffs, taxes, onboarding and driver permit review",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <header className="top">
          <StaffNav fallback={<strong>TransPo</strong>}><strong>TransPo · Admin</strong></StaffNav>
          <StaffNav>
            <nav>
              <Link href="/">Tableau de bord</Link>
              <Link href="/tariffs">Tarifs</Link>
              <Link href="/trips">Courses</Link>
              <Link href="/people">Clients</Link>
              <Link href="/drivers">Chauffeurs</Link>
              <Link href="/permits">Permis à vérifier</Link>
              <Link href="/payments">Paiements</Link>
              <Link href="/quebec">Québec</Link>
              <Link href="/fees">Frais plateforme</Link>
              <Link href="/settings">Paramètres</Link>
            </nav>
          </StaffNav>
          <StaffNav><AccountBox /></StaffNav>
        </header>
        <main><AuthGuard>{children}</AuthGuard></main>
      </body>
    </html>
  );
}
