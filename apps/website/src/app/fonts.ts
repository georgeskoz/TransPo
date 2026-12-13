import { Plus_Jakarta_Sans } from "next/font/google";

// Self-hosted at build time (no request to Google from visitors' browsers).
export const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["400", "600", "700", "800"], display: "swap" });
