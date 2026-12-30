# @mempengy/core

The engine. Receives its feature list from the entry point.

See ARCHITECTURE.md, "Repository layout", for what this package may import.

The Kubernetes provisioner uses a configurable prefix followed by a 16-character owner digest for stable per-owner pod names (default `workspace-`), and sets `PENGY_USERNAME` in the pod environment so operators can identify the user. See the [provisioning guide](../../docs/provisioning-guide.md) for configuration and prefix changes.

Temporary workspace output discovery supports both GNU and BSD `stat`. The loopback data dispatcher carries a caller's run lease; container operations instead use the container lease fence.
