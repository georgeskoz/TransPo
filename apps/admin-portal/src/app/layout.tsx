import type { Metadata } from "next";
import "./globals.css";
import { AuthGuard } from "./auth-guard";
import { Header } from "./header";
import { LangProvider } from "./i18n";

export const metadata: Metadata = {
  title: "TransPo Admin",
  description: "Tarifs, taxes, inscription et permis des chauffeurs · Tariffs, taxes, onboarding and driver permits",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr-CA">
      <body>
        <LangProvider>
          <Header />
          <main><AuthGuard>{children}</AuthGuard></main>
        </LangProvider>
      </body>
    </html>
  );
}
