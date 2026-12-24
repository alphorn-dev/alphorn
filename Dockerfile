FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
# Keep in sync with "packageManager" in package.json.
RUN corepack enable && corepack prepare pnpm@12.11.2 --activate

# Install dependencies
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

# Build the application
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate Prisma client
RUN pnpm prisma generate

# Build Next.js
ARG APP_VERSION=dev
ENV NEXT_PUBLIC_APP_VERSION=$APP_VERSION
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# Bundle standalone worker, standalone SSE server (MODE=sse) and the
# OpenTelemetry bootstrap (loaded only when OTEL_EXPORTER_OTLP_ENDPOINT is set,
# see docker-entrypoint.sh)
RUN pnpm build:worker && pnpm build:sse && pnpm build:otel

# Add the worker's, SSE server's and otel.mjs's runtime files to the traced
# standalone output, so the image ships only what the entrypoints load.
RUN node scripts/trace-worker.mjs

# Prisma CLI for `migrate deploy` at startup, isolated from the app's traced
# node_modules (it pulls in ~250 MB the app itself never loads).
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS prisma-cli
WORKDIR /opt/prisma
COPY docker/prisma-cli/package.json docker/prisma-cli/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY prisma ./prisma
COPY prisma.config.ts ./

# Production image: plain Node, no pnpm/corepack/npm needed at runtime.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runner
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# service.version for OpenTelemetry (docker-entrypoint.sh)
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
# Read at runtime by the esbuild bundles (src/lib/version.ts); Next inlines it at build.
ENV NEXT_PUBLIC_APP_VERSION=$APP_VERSION

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=prisma-cli /opt/prisma /opt/prisma

# Copy built assets
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/worker.mjs ./worker.mjs
COPY --from=builder --chown=nextjs:nodejs /app/sse-server.mjs ./sse-server.mjs
COPY --from=builder --chown=nextjs:nodejs /app/otel.mjs ./otel.mjs
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --chmod=755 docker-entrypoint.sh ./docker-entrypoint.sh

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

ENTRYPOINT ["./docker-entrypoint.sh"]
