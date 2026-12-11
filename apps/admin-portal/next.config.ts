import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Shared workspace packages ship TypeScript sources.
  transpilePackages: ["@transpo/client", "@transpo/pricing", "@transpo/onboarding"],
  // Self-contained server for the Docker image (deploy/admin.Dockerfile). Traced from the
  // monorepo root so the workspace packages are included.
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // Lets the browser know which Vercel environment it runs in: demo mode is refused in production.
  env: { NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV ?? process.env.NEXT_PUBLIC_VERCEL_ENV ?? "" },
};

export default nextConfig;
