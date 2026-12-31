# Self-Hosting Mempengy Server

Mempengy Server lets you run Mempengy Work on your own machine, VPS, or homelab and access it from any browser (or connect the Desktop app). To run people's commands on computers the server starts for them (Docker or Kubernetes), read the [provisioning guide](./provisioning-guide.md). To install on Kubernetes, use the [Helm guide](./helm-guide.md).

## Quick start with Docker Compose

1. Create a `.env` file beside `docker-compose.yml`:

```sh
PENGY_SERVER_TOKEN=$(openssl rand -hex 24)
PENGY_SECRET_KEY=$(openssl rand -hex 32)
PENGY_SERVER_NAME="My Mempengy Cloud"
POSTGRES_PASSWORD=replace-with-a-strong-password
PENGY_BLOB_URL=s3://your-bucket/pengy?region=us-east-1
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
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
npm run build:server
PENGY_SERVER_TOKEN=your-access-code \
PENGY_SECRET_KEY=your-encryption-secret \
PENGY_DATABASE_URL=postgres://user:password@localhost/pengy \
PENGY_BLOB_URL=s3://your-bucket/pengy?region=us-east-1 \
PENGY_PROVISIONER=process \
npm run start:server
```

## Environment variables

| Variable                | Default                                  | Description                                                                                                                      |
| ----------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`                  | `127.0.0.1` (`0.0.0.0` in Docker)        | Bind interface                                                                                                                   |
| `PORT`                  | `47800`                                  | HTTP + WebSocket listen port                                                                                                     |
| `PENGY_DATA_DIR`        | `~/.mempengy-server` (`/data` in Docker) | Disposable control-plane working directory                                                                  |
| `PENGY_SERVER_TOKEN`    | random per launch                        | Access code for browser sign-in and Bearer auth                                                                                  |
| `PENGY_SECRET_KEY`      | _(unset — in-memory only)_               | Passphrase used to encrypt stored API keys and OAuth tokens on disk                                                              |
| `PENGY_SERVER_NAME`     | `Mempengy Server`                        | Display name shown on the sign-in screen and sidebar footer                                                                      |
| `PENGY_PUBLIC_URL`      | _(unset)_                                | Public `https://` origin; **required** for OAuth MCP connectors (`/oauth/connectors/callback`)                                   |
| `PENGY_DATABASE_URL`    | _(required)_                             | PostgreSQL database URL                                                                          |
| `PENGY_BLOB_URL`        | _(required)_                             | S3-compatible object store URL; credentials come from the SDK environment or instance role |
| `PENGY_SHARED_FOLDERS`  | _(unset)_                                | Folders of the server that every Hub user may use as project folders: absolute paths, commas between. Without it, only their own |
| `PENGY_CHROME_PATH`     | auto-detected                            | Path to Chrome/Chromium for the live cloud browser and PDF export                                                                |
| `PENGY_ALLOW_BYOK`      | `false`                                  | Enable session-only sharing of Desktop API keys over HTTPS                                                                       |
| `PENGY_ALLOW_BYOK_HTTP` | `false`                                  | Also accept keys over HTTP when `PENGY_ALLOW_BYOK=true`                                                                          |
| `PENGY_PROVIDERS_FILE`  | _(unset)_                                | Path to a YAML file describing server-managed models and authorizers; `--providers` overrides it                                 |

## Connecting Desktop

In Desktop settings, choose Connect another cloud and enter the server origin. Sign in in the system browser and choose Open in Desktop app. The browser returns a one-time code bound to the initiating Desktop request. You can also start from the web sidebar on HTTPS and confirm the server in Desktop. After a server restart, sign in again from the affected cloud's sidebar banner.

Set `PENGY_ALLOW_BYOK=true` to let Desktop users share saved provider API keys for the current session. In a cloud chat, open the model picker, choose **Use a desktop key…**, then select a provider and confirm. Desktop lists the provider's models on your computer and shows them in its own picker, so the server is told nothing until you send a message. The key goes with each message you send and is held in memory only while that message's turn runs, so a restart or a dropped connection cannot leave the cloud with a stale key. Work nobody sent a key for, such as a background job waking a chat while you are away, cannot use it: the chat says so, and your next message carries on. Set `PENGY_DEBUG_BYOK=true` to log (without any key) when keys are held and let go.

For local testing, start the server with `PENGY_ALLOW_BYOK=true PENGY_ALLOW_BYOK_HTTP=true npm run start:server` or set both variables in the Compose `.env` file. Restart the server and reconnect Desktop to refresh its capabilities. HTTP sends keys in plaintext. Keep the listener private. Desktop accepts HTTP origins only on loopback, such as `http://127.0.0.1:47800`. Sending a key with a message requires an authenticated session.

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

To discover supported models automatically from an OpenAI-compatible endpoint instead of listing every model manually, set `autoPopulateModels: true`. The server queries `GET <baseUrl>/models` with the provider's static `headers`, caches the discovered catalog in memory (for `maxCacheTtlSeconds`, defaulting to 300 seconds), and still runs the provider's `authorizer` per user for every discovered model. You can optionally narrow the discovered set with `allowedModels` (upstream model IDs) and override display names, IDs, context windows, or capabilities for specific discovered models with `models`:

```yaml
providers:
  - id: company
    name: Company models
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    headers:
      Authorization:
        env: COMPANY_API_KEY
    autoPopulateModels: true
    allowedModels:
      - gpt-4o
      - o3-mini
    models:
      - id: o3-mini
        name: O3 Mini (No Tools)
        capabilities:
          tools: false
```

The current single-user server supplies the identity `{ issuer: 'single-user-server', id: 'local' }` without OAuth claims or tokens. Per-user OAuth identity and credentials require a future authenticator. Authorizer modules run with the server's privileges; install only code the administrator trusts.

## Putting HTTPS in front (required for OAuth connectors)

OAuth MCP connectors require a public `https://` URL (`PENGY_PUBLIC_URL=https://pengy.example.com`). Select the cloud in Plugins to configure its connectors. The server calls HTTP MCP tools and keeps OAuth tokens on the server. Set `PENGY_SECRET_KEY` to retain encrypted tokens across server restarts. If a connector needs sign-in during a tool call, use the card in the chat to resume that request. The wait expires after five minutes.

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
