# The website, the worker, the monitor and the operator commands all run from this one image.
FROM node:24.24.0-trixie-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV COREPACK_HOME=/opt/corepack NEXT_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
RUN corepack enable
WORKDIR /app
# On its own, so that pnpm is downloaded again only when its version changes.
COPY package.json ./
RUN corepack install
COPY . .

# Packages, what the registry says about them, and Prisma's engine stay in a cache: the next build is much
# faster, and one that failed halfway continues where it stopped.
FROM base AS build
RUN --mount=type=cache,id=invoice-inbox-pnpm,target=/pnpm-store \
  XDG_CACHE_HOME=/pnpm-store/cache pnpm install --frozen-lockfile --store-dir /pnpm-store --fetch-timeout 600000 --network-concurrency 8
RUN --mount=type=cache,id=invoice-inbox-prisma,target=/root/.cache/prisma \
  cd packages/db && node_modules/.bin/prisma generate
RUN cd apps/web && pnpm run build && rm -rf .next/cache

# Only for `inbox.sh staging attack`: the code with its tests.
FROM build AS test
RUN mkdir -p /data/storage && chown -R node:node /data
USER node

FROM base AS app
# First, so that this waits for the build and finds every package in the cache.
COPY --from=build /app/apps/web/.next apps/web/.next
RUN --mount=type=cache,id=invoice-inbox-pnpm,target=/pnpm-store \
  XDG_CACHE_HOME=/pnpm-store/cache pnpm install --prod --frozen-lockfile --prefer-offline --store-dir /pnpm-store
RUN --mount=type=cache,id=invoice-inbox-prisma,target=/root/.cache/prisma \
  cd packages/db && node_modules/.bin/prisma generate
# Customer files live on a volume. The code itself belongs to root, so the app cannot change it.
RUN mkdir -p /data/storage /data/status && chown -R node:node /data
ENV NODE_ENV=production STORAGE_DIR=/data/storage STATUS_DIR=/data/status
USER node
WORKDIR /app/apps/web
