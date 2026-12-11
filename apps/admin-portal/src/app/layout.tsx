import type { Metadata } from "next";
import "./globals.css";
import { AuthGuard } from "./auth-guard";
import { Shell } from "./shell";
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
          <Shell><AuthGuard>{children}</AuthGuard></Shell>
        </LangProvider>
      </body>
    </html>
  );
}
