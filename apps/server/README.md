# @mempengy/server

Headless control-plane server and agent-container entrypoint. Build with `npm run build:server`.

See [ARCHITECTURE.md](../../ARCHITECTURE.md), "Repository layout", for what this package may import.

## Server modes and presets

The server runs as an active-active HA control plane (`PENGY_DATABASE_URL` pointing to PostgreSQL, `PENGY_SECRET_KEY`, an S3-compatible `PENGY_BLOB_URL`, and `PENGY_PROVISIONER` set to `docker`, `kubernetes`, or `process` for local testing). Each signed-in user gets a disposable agent container started on demand (see [docs/provisioning-guide.md](../../docs/provisioning-guide.md)).

- `node apps/server/dist/index.js`: starts the control-plane server.
- `node apps/server/dist/index.js container`: runs inside each user's disposable agent container.
- `node apps/server/dist/index.js outgoing-proxy`: runs the restricted outgoing proxy for agent containers.
- `node apps/server/dist/index.js doctor`: checks the database, blob store, data folder, and public address before starting.

Presets (`--preset` or `PENGY_PRESET`): `docker` (default) or `kubernetes`.

**Trust rule.** Using `PENGY_PROVISIONER=process` with a multi-user Hub config runs agent processes on the server's own machine. The server refuses to start unless `--acknowledge-shared-trust` (or `PENGY_ACKNOWLEDGE_SHARED_TRUST=true`) is set. Otherwise use `docker` or `kubernetes`.

**Health endpoints.** `/healthz` returns 200 while the process is up; `/readyz` returns 200 while PostgreSQL answers.

The authenticated bootstrap and session responses include the signed-in account's public name, email, mapped username and user ID when available; they never include authenticator claims or credentials.

The control-plane data directory is disposable. Each server needs the same PostgreSQL database, blob store and shared keys; keep each concurrent server's `PENGY_NODE_ID` unique. The Helm chart uses one ephemeral directory per pod.
