import type { Metadata } from "next";
import "../globals.css";
import { jakarta } from "../fonts";

export const metadata: Metadata = { metadataBase: new URL("https://www.transpo.site") };

// English site (/en). See ../(fr)/layout.tsx for why each language has its own root layout.
export default function EnglishLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-CA">
      <body className={jakarta.className}>{children}</body>
    </html>
  );
}
