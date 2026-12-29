# @mempengy/core

The engine. Receives its feature list from the entry point.

See ARCHITECTURE.md, "Repository layout", for what this package may import.

Desktop and compute share `AgentService`. The server dispatches a leased turn through `boot/dispatch.ts`. Compute uses the local workspace and a model bridge. Control persists settings and installations through `boot/installations.ts` and handles checkpoint writes. See [the provisioning guide](../../docs/provisioning-guide.md).
