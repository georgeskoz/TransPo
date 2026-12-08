import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Shared workspace packages ship TypeScript sources.
  transpilePackages: ["@transpo/client", "@transpo/pricing", "@transpo/onboarding"],
};

export default nextConfig;
