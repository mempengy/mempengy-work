# @mempengy/server

Headless server. Build with npm run build:server.

See ARCHITECTURE.md, "Repository layout", for what this package may import.

## Roles, presets and joining a computer

One process runs one or more **roles**. `--roles` (or `PENGY_ROLES`) takes `all` (the default), `control`, or `compute`; the loop that runs the agent is part of `control` in this release. A **preset** (`--preset` or `PENGY_PRESET`) only fills in defaults:

| Preset       | Roles          | Users' commands run                        |
| ------------ | -------------- | ------------------------------------------ |
| `solo`       | all            | on this machine                            |
| `team`       | all            | on this machine (see the trust rule below) |
| `docker`     | control + loop | on computers that join the server          |
| `kubernetes` | control + loop | on computers that join the server          |

With `compute.provisioner: docker` or `kubernetes` in the Hub config the server starts a computer for each person when a chat first needs one (see [the provisioning guide](../../docs/provisioning-guide.md)). A person can also add a computer in **Settings > Advanced > Your computers**, which shows a join code that works once, for 15 minutes. On the computer:

```sh
PENGY_JOIN_TOKEN=pgj_… mempengy-server --roles compute --join https://server.example.com
# or: PENGY_JOIN_TOKEN=pgj_… mempengy compute --hub https://server.example.com
```

The computer trades the code for its own key, keeps it in its data folder (`--data-dir`, default `~/.mempengy-compute`), and later starts need no code. Compute dials out; nothing connects in. `HTTPS_PROXY` and `NO_PROXY` are honoured for `https` addresses.

**Trust rule.** With a sign-in layer (a Hub config) and commands run on the server's own machine (`solo`, `team`, `--roles all`), a command can read the server's keys and database and other users' folders. The server refuses to start unless you pass `--acknowledge-shared-trust` (or `PENGY_ACKNOWLEDGE_SHARED_TRUST=true`) to say that is meant. Otherwise use the `docker` or `kubernetes` preset.

**`doctor`.** `mempengy-server doctor` (with the same flags and environment as the server) checks the database, the blob store, the data folder, the public address and the trust rule, and for a compute process the server's address and the join code. The server runs the same checks before it starts and says why it will not. `/healthz` is true while the process is up; `/readyz` is true while the database answers.

**Image.** `docker build -f apps/server/Dockerfile .` makes the one image for every role. Run as it is, it is `solo`. Set `PENGY_PRESET` to `team`, `docker` or `kubernetes` for those shapes. For a computer that joins a server, set:

```sh
docker run -e PENGY_ROLES=compute -e PENGY_ISOLATION=container -e PENGY_HUB_URL=https://server.example.com \
  -e PENGY_JOIN_TOKEN=pgj_… -v mempengy-computer:/data mempengy-work-server
```

Examples: `deploy/team/compose.yaml`, `deploy/docker/compose.yaml`, and the chart in `deploy/kubernetes/mempengy` (see [docs/helm-guide.md](../../docs/helm-guide.md)).

**Moving from the `-control` and `-compute` images.** They are no longer published: use `mempengy-work-server`.

- A server that relied on `-control` for its preset needs `PENGY_PRESET=docker` or `kubernetes`.
- A computer you start yourself needs `PENGY_ROLES=compute` and `PENGY_ISOLATION=container`.
- The user id of computers changed from 10001 to 1001. Give an existing Docker volume to it once: `docker run --rm --user root -v <volume>:/volume mempengy-work-server chown -R 1001:1001 /volume`.
