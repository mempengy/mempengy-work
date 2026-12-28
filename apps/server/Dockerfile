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

# What every image carries: the server bundle and its run-time dependencies.
FROM node:26-bookworm-slim AS base
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=47800 \
    PENGY_DATA_DIR=/data

COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
# The OAuth pages read the theme's tokens.css, and the built-in skills are copied from skills/, relative to the working directory.
COPY --from=builder /app/packages/themes/src ./packages/themes/src
COPY skills ./skills

# The control role alone, for the `docker` and `kubernetes` presets: no browser and no build tools, because users' commands run on
# computers that join it, not here. Build it with `--target control`.
FROM base AS control
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --shell /bin/bash pengy \
  && mkdir -p /data \
  && chown -R pengy:pengy /app /data
ENV PENGY_PRESET=docker
USER pengy
VOLUME ["/data"]
EXPOSE 47800
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47800) + '/readyz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/server/dist/index.js", "--static-dir", "apps/web/dist"]

# The compute role: the tools a workspace needs, which administrators extend with their own toolchains. It dials out to the server named
# by PENGY_HUB_URL, with a join code in PENGY_JOIN_TOKEN the first time, and keeps its own key in /data. Build it with `--target compute`.
FROM base AS compute
RUN apt-get update && apt-get install -y --no-install-recommends \
    bubblewrap \
    build-essential \
    ca-certificates \
    chromium \
    curl \
    fonts-liberation \
    git \
    python3 \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 10001 --create-home --shell /bin/bash pengy \
  && mkdir -p /data /workspace \
  && chown -R pengy:pengy /app /data /workspace \
  && chmod 1777 /data
# A started computer may run as the person's own user and group ids, which have no entry here: /data is writable by any of them, and the
# server sets HOME for it. Nothing in the image may depend on user 10001.
# Bubblewrap needs user namespaces, which the default container profiles block. Where it cannot start, this container is the boundary
# (the network is whatever the container's network allows), so commands run in it as they are rather than being refused.
ENV PENGY_ROLES=compute \
    PENGY_ISOLATION=container \
    PENGY_CHROME_PATH=/usr/bin/chromium
USER pengy
WORKDIR /workspace
VOLUME ["/data", "/workspace"]
CMD ["node", "/app/apps/server/dist/index.js"]

# Everything in one image, for `solo` and `team`: the server and the tools its own computer needs. The default target.
FROM base AS runtime

# Chromium powers the headless livestream browser and PDF artifact exports; git powers Code projects.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bubblewrap \
    ca-certificates \
    chromium \
    fonts-liberation \
    git \
  && rm -rf /var/lib/apt/lists/*

ENV PENGY_CHROME_PATH=/usr/bin/chromium

RUN useradd --create-home --shell /bin/bash pengy \
  && mkdir -p /data \
  && chown -R pengy:pengy /app /data

USER pengy
VOLUME ["/data"]
EXPOSE 47800

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47800) + '/readyz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js", "--static-dir", "apps/web/dist"]
