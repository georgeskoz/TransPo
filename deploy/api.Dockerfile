# TransPo API (Fastify). Build from the repository root:
#   docker build -f deploy/api.Dockerfile -t transpo-api .
# The same image runs migrations: docker run --rm --env-file ... transpo-api node scripts/migrate.mjs --seed
FROM node:22-slim
ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

# Manifests first so the dependency layer is cached between code changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/pricing/package.json packages/pricing/
COPY packages/geo/package.json packages/geo/
COPY packages/dispatch/package.json packages/dispatch/
COPY packages/onboarding/package.json packages/onboarding/
# Only the API and the packages it uses (the mobile apps and portal are not installed).
# devDependencies stay: the API runs its TypeScript with tsx, and the migration runner uses the root's pg.
# Optional extra CA (build secret "extra_ca"): only for PCs whose antivirus inspects HTTPS (e.g. Norton),
# see docker-compose.test.yml. Without it the file is absent and Node ignores the setting.
RUN --mount=type=secret,id=extra_ca,target=/tmp/extra-ca.crt,required=false \
    NODE_EXTRA_CA_CERTS=/tmp/extra-ca.crt pnpm install --frozen-lockfile --prod=false --filter "@transpo/api..." --filter transpo

COPY packages/pricing packages/pricing
COPY packages/geo packages/geo
COPY packages/dispatch packages/dispatch
COPY packages/onboarding packages/onboarding
COPY apps/api/src apps/api/src
COPY apps/api/tsconfig.json apps/api/
COPY db db
COPY scripts/migrate.mjs scripts/add-staff.mjs scripts/

USER node
WORKDIR /app/apps/api
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "src/server.ts"]
