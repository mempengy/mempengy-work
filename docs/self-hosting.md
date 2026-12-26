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
