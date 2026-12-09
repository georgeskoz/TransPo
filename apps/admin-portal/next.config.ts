import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Shared workspace packages ship TypeScript sources.
  transpilePackages: ["@transpo/client", "@transpo/pricing", "@transpo/onboarding"],
  // Self-contained server for the Docker image (deploy/admin.Dockerfile). Traced from the
  // monorepo root so the workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../.."),
};

export default nextConfig;
