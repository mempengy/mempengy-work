# syntax=docker/dockerfile:1
# Headless server image. Build from the repository root: `docker build -f apps/server/Dockerfile -t mempengy-work-server .`
#
# One image for every role. Run as it is, it is the all-in-one (`solo`): the server, which runs users' commands itself. What it does
# instead is chosen at start:
#   PENGY_PRESET=team                                 the same, for a small trusted group
#   PENGY_PRESET=docker or kubernetes                 the server alone; computers that join it run the commands
#   PENGY_ROLES=compute PENGY_ISOLATION=container     a computer, which dials out to PENGY_HUB_URL
# A user's container (PENGY_AGENT_IN_CONTAINER=1) runs `node apps/server/dist/index.js container` instead, with its join token on
# standard input (`AGENT_COMMAND` in packages/core/src/provisioning/compute-profiles.ts).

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

# The server and every tool a computer needs, which administrators extend with their own toolchains.
FROM node:26-bookworm-slim
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=47800 \
    PENGY_DATA_DIR=/data \
    PENGY_CHROME_PATH=/usr/bin/chromium

# Chromium powers the headless livestream browser and PDF artifact exports; git powers Code projects.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bubblewrap \
    build-essential \
    ca-certificates \
    chromium \
    curl \
    fonts-liberation \
    gh \
    git \
    python3 \
  && rm -rf /var/lib/apt/lists/*

# A started computer may run as the person's own user and group ids, which have no entry here: /data is writable by any of them, and the
# server sets HOME for it. Nothing in the image may depend on user 1001. The program belongs to root, so nothing that runs as an
# ordinary user can change it.
RUN useradd --uid 1001 --create-home --shell /bin/bash pengy \
  && mkdir -p /data /workspace \
  && chown pengy:pengy /data /workspace \
  && chmod 1777 /data

COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
# The OAuth pages read the theme's tokens.css, and the built-in skills are copied from skills/, relative to the working directory.
COPY --from=builder /app/packages/themes/src ./packages/themes/src
COPY skills ./skills

USER pengy
VOLUME ["/data", "/workspace"]
EXPOSE 47800

# A computer listens on no port, so there is nothing to ask it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "if (process.env.PENGY_ROLES === 'compute') process.exit(0); fetch('http://127.0.0.1:' + (process.env.PORT || 47800) + '/readyz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js", "--static-dir", "apps/web/dist"]
