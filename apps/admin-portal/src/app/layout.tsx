import type { Metadata } from "next";
import "./globals.css";
import { AuthGuard } from "./auth-guard";
import { Shell } from "./shell";
import { LangProvider } from "./i18n";
import { serverLang } from "./lang-cookie";

export const metadata: Metadata = {
  title: "TransPo Admin",
  description: "Tarifs, taxes, inscription et permis des chauffeurs · Tariffs, taxes, onboarding and driver permits",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await serverLang();
  return (
    <html lang={lang === "en" ? "en-CA" : "fr-CA"}>
      <body>
        <LangProvider initial={lang}>
          <Shell><AuthGuard>{children}</AuthGuard></Shell>
        </LangProvider>
      </body>
    </html>
  );
}
