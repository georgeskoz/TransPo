import type { Metadata } from "next";
import "../globals.css";
import { jakarta } from "../fonts";
import { CONTENT } from "../content";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.transpo.site"),
  title: CONTENT.fr.title,
  description: CONTENT.fr.description,
  alternates: { canonical: "/", languages: { "fr-CA": "/", "en-CA": "/en" } },
};

// French site (/). The English site (/en) has its own root layout, so each page tells the browser
// its real language: with one shared <html lang="fr-CA">, browsers took /en for a French page
// (offering to translate it, reading it with a French voice).
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr-CA">
      <body className={jakarta.className}>{children}</body>
    </html>
  );
}
