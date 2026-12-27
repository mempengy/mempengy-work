# syntax=docker/dockerfile:1

FROM node:26-bookworm-slim AS builder
WORKDIR /app

# Skip Electron binary download when building the headless server image.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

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

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/out ./out
COPY --from=builder /app/skills ./skills
COPY --from=builder /app/src/themes ./src/themes

RUN useradd --create-home --shell /bin/bash pengy \
  && mkdir -p /data \
  && chown -R pengy:pengy /app /data

USER pengy
VOLUME ["/data"]
EXPOSE 47800

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47800) + '/.well-known/mempengy').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "out/main/server.js"]
