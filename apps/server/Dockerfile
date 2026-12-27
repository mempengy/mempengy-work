# syntax=docker/dockerfile:1
# Headless server image. Build from the repository root: `docker build -f apps/server/Dockerfile -t mempengy-work-server .`

FROM node:26-bookworm-slim AS builder
WORKDIR /app

# The build tools are root devDependencies, so the build installs the whole workspace; the Electron binary is not downloaded.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
COPY modules ./modules
COPY tools ./tools
COPY tsconfig.json ./
# Reduce the sources to the package manifests, for the runtime install below (the lockfile needs every workspace's manifest).
RUN mkdir /manifests && find apps packages modules -name package.json -not -path '*/node_modules/*' | tar -cf - -T - | tar -xf - -C /manifests
RUN npm ci --ignore-scripts
RUN npm run build:server

# Only what the server needs at run time: its own workspace and the packages it bundles, not the root's dependencies (Electron, the
# renderer's UI libraries, the packaging tools).
FROM node:26-bookworm-slim AS dependencies
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY --from=builder /manifests ./
RUN npm ci --ignore-scripts --omit=dev -w @mempengy/server

FROM node:26-bookworm-slim AS runtime
WORKDIR /app

# Chromium powers the headless livestream browser and PDF artifact exports; git powers Code projects.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
    fonts-liberation \
    git \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=47800 \
    PENGY_DATA_DIR=/data \
    PENGY_CHROME_PATH=/usr/bin/chromium

COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
# The OAuth pages read the theme's tokens.css, and the built-in skills are copied from skills/, relative to the working directory.
COPY --from=builder /app/packages/themes/src ./packages/themes/src
COPY skills ./skills

RUN useradd --create-home --shell /bin/bash pengy \
  && mkdir -p /data \
  && chown -R pengy:pengy /app /data

USER pengy
VOLUME ["/data"]
EXPOSE 47800

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47800) + '/.well-known/mempengy').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js", "--static-dir", "apps/web/dist"]
