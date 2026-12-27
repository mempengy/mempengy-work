# Self-Hosting Mempengy Server

Mempengy Server lets you run Mempengy Work on your own machine, VPS, or homelab and access it from any browser (or connect the Desktop app in Stage 2).

## Quick start with Docker Compose

1. Create a `.env` file beside `docker-compose.yml`:

```sh
PENGY_SERVER_TOKEN=$(openssl rand -hex 24)
PENGY_SECRET_KEY=$(openssl rand -hex 32)
PENGY_SERVER_NAME="My Mempengy Cloud"
# Required only if you connect OAuth MCP apps (Notion, Slack, Google Drive, etc.):
# PENGY_PUBLIC_URL=https://pengy.example.com
```

2. Build and start the server:

```sh
docker compose up -d --build
```

3. Open `http://127.0.0.1:47800` in your browser and enter `PENGY_SERVER_TOKEN` on the sign-in screen.

## Running without Docker (Node.js 26)

```sh
npm ci
npm run build
PENGY_SERVER_TOKEN=your-access-code \
PENGY_SECRET_KEY=your-encryption-secret \
npm run start:server
```

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Bind interface |
| `PORT` | `47800` | HTTP + WebSocket listen port |
| `PENGY_DATA_DIR` | `~/.mempengy-server` (`/data` in Docker) | Persistent storage for SQLite, blobs, and cloud project folders |
| `PENGY_SERVER_TOKEN` | random per launch | Access code for browser sign-in and Bearer auth |
| `PENGY_SECRET_KEY` | *(unset — in-memory only)* | Passphrase used to encrypt stored API keys and OAuth tokens on disk |
| `PENGY_SERVER_NAME` | `Mempengy Server` | Display name shown on the sign-in screen and sidebar footer |
| `PENGY_PUBLIC_URL` | *(unset)* | Public `https://` origin; **required** for OAuth MCP connectors (`/oauth/connectors/callback`) |
| `PENGY_DATABASE_URL` | *(unset — local SQLite)* | Optional `postgres://...` or `mysql://...` database URL |
| `PENGY_CHROME_PATH` | auto-detected | Path to Chrome/Chromium for the live cloud browser and PDF export |
| `PENGY_PROVIDERS_FILE` | *(unset)* | Path to a YAML file describing server-managed models and authorizers; `--providers` overrides it |

## Server-managed models

Set `PENGY_PROVIDERS_FILE` to a YAML file readable by the server. Paths to authorizer modules are relative to that file. The initial implementation supports OpenAI-compatible APIs and requires HTTPS, except for loopback development endpoints. Mount the file and hook modules into the container if using Docker.

```yaml
version: 1
maxCacheTtlSeconds: 300
modelAuthorizers:
  company:
    module: ./company-model-authorizer.mjs
    options:
      audience: https://models.example.org
providers:
  - id: company
    name: Company models
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    headers:
      X-Proxy-Key:
        env: COMPANY_PROXY_KEY
    authorizer: company
    models:
      - id: assistant
        model: upstream-model-name
        name: Assistant
        contextWindow: 128000
        capabilities:
          input: [text, image]
          tools: true
```

A trusted module exports a default factory receiving `options`. It returns an object with `async authorize({ user, provider, model, signal })`. Return `{ allowed: true, headers, cacheTtlSeconds }` or `{ allowed: false, cacheTtlSeconds }`. The hook implements any token exchange itself. The server caches decisions and headers only in memory, for at most `maxCacheTtlSeconds`; choose a shorter TTL when credentials expire sooner. Without an authorizer, authenticated users can use the configured models with the static headers. Restart the server after changing the file or module.

The current single-user server supplies the identity `{ issuer: 'single-user-server', id: 'local' }` without OAuth claims or tokens. Per-user OAuth identity and credentials require a future authenticator. Authorizer modules run with the server's privileges; install only code the administrator trusts.

## Putting HTTPS in front (required for OAuth connectors)

OAuth MCP connectors require a public `https://` URL (`PENGY_PUBLIC_URL=https://pengy.example.com`).

### Caddy example

```caddy
pengy.example.com {
    reverse_proxy 127.0.0.1:47800
}
```

Caddy automatically sets `X-Forwarded-Proto: https` (so session cookies receive the `Secure` flag) and proxies WebSocket upgrades for `/api/events`.

### Tailscale Serve example

```sh
tailscale serve --bg http://127.0.0.1:47800
```

Then set `PENGY_PUBLIC_URL=https://<your-machine>.<your-tailnet>.ts.net`.
