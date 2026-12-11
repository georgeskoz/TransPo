import type { NextConfig } from "next";

// Public marketing site (www.transpo.site). Plain static pages: no server, no API calls.
const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
};

export default nextConfig;
