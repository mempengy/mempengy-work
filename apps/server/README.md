# @mempengy/server

Headless server. Build with npm run build:server.

See ARCHITECTURE.md, "Repository layout", for what this package may import.

## Control and compute

The server runs the control role. Set `PENGY_PRESET` to `docker` (default) or `kubernetes`, and configure `PENGY_COMPUTE_IMAGE` and `PENGY_COMPUTE_HUB_URL` or their Hub equivalents. The server provisions a computer for each active workspace. The provisioner starts the compute role with a one-use token. Run `mempengy-server doctor` with the same settings to check the deployment.

Build the image with `docker build -f apps/server/Dockerfile .`. The image runs as the non-root user `pengy`. Root owns the application, dependencies and built-in skills under `/app`. The runtime user can write to `/data`, `/workspace` and its home.

The control plane manages conversations, settings, installed files, credentials and model requests. Compute runs the agent and its workspace tools. For examples see [Docker Compose](../../deploy/docker/compose.yaml), the [provisioning guide](../../docs/provisioning-guide.md) and the [Helm guide](../../docs/helm-guide.md).
