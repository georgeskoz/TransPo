import type { Metadata } from "next";
import "./globals.css";
import { CONTENT } from "./content";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.transpo.site"),
  title: CONTENT.fr.title,
  description: CONTENT.fr.description,
  alternates: { canonical: "/", languages: { "fr-CA": "/", "en-CA": "/en" } },
};

// French first (Quebec launch). The English page sets its own lang on its content.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr-CA">
      <body>{children}</body>
    </html>
  );
}
