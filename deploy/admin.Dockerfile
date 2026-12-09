# TransPo admin portal (Next.js standalone server). Build from the repository root:
#   docker build -f deploy/admin.Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.ca -t transpo-admin .
# NEXT_PUBLIC_API_URL is baked into the browser code at build time: rebuild when it changes.
FROM node:22-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/admin-portal/package.json apps/admin-portal/
COPY packages/client/package.json packages/client/
COPY packages/pricing/package.json packages/pricing/
COPY packages/geo/package.json packages/geo/
COPY packages/onboarding/package.json packages/onboarding/
RUN pnpm install --frozen-lockfile --filter "@transpo/admin-portal..."
COPY packages/client packages/client
COPY packages/pricing packages/pricing
COPY packages/geo packages/geo
COPY packages/onboarding packages/onboarding
COPY apps/admin-portal apps/admin-portal
ARG NEXT_PUBLIC_API_URL
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "Pass --build-arg NEXT_PUBLIC_API_URL=https://api.your-domain" && exit 1)
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
# Shown on the public /delete-account page for requests by email (optional).
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ENV NEXT_PUBLIC_SUPPORT_EMAIL=$NEXT_PUBLIC_SUPPORT_EMAIL
RUN pnpm --filter @transpo/admin-portal build

FROM node:22-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node /app/apps/admin-portal/.next/standalone ./
COPY --from=build --chown=node /app/apps/admin-portal/.next/static ./apps/admin-portal/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/admin-portal/server.js"]
