import type { Metadata } from "next";
import "../globals.css";

export const metadata: Metadata = { metadataBase: new URL("https://www.transpo.site") };

// English site (/en). See ../(fr)/layout.tsx for why each language has its own root layout.
export default function EnglishLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-CA">
      <body>{children}</body>
    </html>
  );
}
