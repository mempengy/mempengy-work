# Provisioning guide for administrators

How to run Mempengy for several people so that each person's commands, files and browser run on a **computer** of their own, and how to start those computers automatically.

This guide describes what the code does today. Things nobody has run against a real Docker engine, Kubernetes cluster, NFS server or git host are marked **not verified**. Plan to test each of them on a spare namespace or host before relying on it. The design background is in [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md); the sign-in side is in [hub-authentication.md](./hub-authentication.md).

## Experimental agent in a container

A session starts the user's agent container on demand. Use PostgreSQL (`PENGY_DATABASE_URL`), an S3-compatible blob store (`PENGY_BLOB_URL`), `PENGY_SECRET_KEY`, a provisioner (`process`, `docker`, or `kubernetes`), and the same image for the server and its agents. The server keeps lasting data. A stopped session loses scratch files and restores saved Git work when the project reopens. The default idle period is 30 minutes. The process provisioner is for local testing only.

For Docker, use an engine that supports isolated bridge gateways. Set `compute.hubUrl` to the hub container's name and port, and `PENGY_OUTGOING_PROXY` to the proxy container's name and port. Run the proxy separately with `node apps/server/dist/index.js outgoing-proxy` on port 3128 and no server secrets. Set `PENGY_PROXY_HOSTS` to a comma-separated list of public hostnames to limit requests. An unset list permits public hosts. The proxy checks all resolved addresses before connecting, including for HTTPS tunnels.

Use `compute.dockerUrl` for the restricted socket service, on a private network shared only with the hub. See `deploy/docker/agent-socket.cfg` for the allowed API routes. The socket service is privileged. Each agent gets its own internal bridge with an isolated IPv4 gateway. Only the hub and proxy join it. The lease ID names the bridge and container for cleanup. For Kubernetes use the [Helm example](helm-guide.md) and an enforcing network plugin. The [handover](handover-agent-in-container.md) records the trial results.

## 1. Terms

| Term            | Meaning                                                                                                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server**      | The `control` role: sign-in, databases, the agent loop, the web app. It never runs a person's commands when you use the `docker` or `kubernetes` preset.                                            |
| **Computer**    | A `compute` process (one container, one pod or one child process) that holds a person's files and runs their commands, jobs, searches and browser. It dials out to the server; nothing connects in. |
| **Provisioner** | The part of the server that starts and stops computers: `none`, `process`, `docker` or `kubernetes`.                                                                                                |
| **Scratch**     | A started computer's own disk. It goes away with the computer. Durable storage exists only where you name it (section 8).                                                                           |

A computer holds **no** model keys, no connector tokens and no database access. It holds one key that lets it talk to the server's executor channel, and it never holds a git token (section 10).

## 2. Choose a deployment

| Preset       | Roles          | Where people's commands run                      | Use it for                                       |
| ------------ | -------------- | ------------------------------------------------ | ------------------------------------------------ |
| `solo`       | all            | On the server's machine                          | One person                                       |
| `team`       | all            | On the server's machine                          | A small trusted group (see the trust rule)       |
| `docker`     | control + loop | On containers the server starts, or that join it | Several people on one host or VM                 |
| `kubernetes` | control + loop | On pods the server starts, or that join it       | An organization, several servers, shared storage |

Set the preset with `--preset` or `PENGY_PRESET`. A preset only fills in defaults; any flag overrides it.

**Trust rule.** If you give the server a Hub config (a sign-in layer) and let it run commands on its own machine (`solo`, `team`, `--roles all`), every user's command can read the server's keys, its database and other users' files. The server refuses to start unless you pass `--acknowledge-shared-trust` (`PENGY_ACKNOWLEDGE_SHARED_TRUST=true`). For people who do not trust each other, use `docker` or `kubernetes`.

**Check before you start.** `mempengy-server doctor` takes the same flags and environment as the server and checks the database, the blob store, the data folder, that the public address agrees with the Hub config, the trust rule, the sandbox engine, and, for a compute process, the server's `/readyz` and the join code. The server runs the same checks at start-up and says why it will not start. `/healthz` (process is up) and `/readyz` (database reachable) are for your load balancer.

## 3. What every server needs

| Environment variable               | Purpose                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PENGY_SERVER_TOKEN`               | The single-user token, and what Desktop pairs with                                                                                                   |
| `PENGY_SECRET_KEY`                 | Encrypts stored secrets (git credentials, session state). Without it the form says it cannot save.                                                   |
| `PENGY_DATABASE_URL`               | A Postgres URL for a Hub. Required for more than one server. Use a role without `BYPASSRLS`.                                                         |
| `PENGY_BLOB_URL`                   | Required S3-compatible store for uploads and artifacts (`s3://bucket/prefix?endpoint=…`).                                                              |
| `PENGY_PUBLIC_URL`                 | The address people sign in at. It must match the Hub config's `publicUrl`.                                                                           |
| `PENGY_HUB_CONFIG`, `--hub-config` | The Hub config file (YAML), see below                                                                                                                |
| `PENGY_SESSION_KEY`                | Seals secrets the Hub keeps (session state, refresh tokens). Set a long random value and keep it the same on every server, so they survive restarts. |
| `PENGY_NODE_ID`                    | A stable name per server process, used for leases. The chart sets it from the pod name.                                                              |
| `PENGY_DATA_DIR`                   | The server's data folder                                                                                                                             |

The full table of server variables, HTTPS examples and BYOK settings is in [self-hosting.md](./self-hosting.md). Sign-in modules (OIDC, OAuth2, SAML, token) are configured under `authenticators:` in the Hub config; see [hub-authentication.md](./hub-authentication.md).

## 4. How computers join

There are two ways, and they use the same channel.

- **By hand.** A person (or you) opens **Settings > Advanced > Your computers**, which shows a one-use join code `pgj_…` valid for 15 minutes. On the computer: `PENGY_JOIN_TOKEN=pgj_… mempengy-server --roles compute --join https://server.example.com` (or `mempengy compute --hub …`). The computer trades the code for its own long-lived key and keeps it in its data folder (`--data-dir`, default `~/.mempengy-compute`, mode 600). Later starts need no code. Only a hash of each secret is stored on the server.
- **Started by the server.** You set `compute.provisioner` (next sections). The server then issues a join code per start, puts it in the new computer's **environment** (never its command line), and the computer joins as above. `docker inspect` or `kubectl get pod -o yaml` shows that code, but it works once and expires with the start request.

Compute needs only outbound access to the server (`compute.hubUrl`). `HTTPS_PROXY` and `NO_PROXY` are honoured for `https` addresses.

## 5. The `compute` section

All keys sit under `compute:` in the Hub config. Without a Hub config, the keys marked "env" can be set with environment variables, and everything else keeps its default.

| Key                  | Default                | Env                            | Meaning                                                                                                                                                                                                                   |
| -------------------- | ---------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provisioner`        | `none`                 | `PENGY_PROVISIONER`            | `none`, `process`, `docker`, `kubernetes`                                                                                                                                                                                 |
| `agentMayProvision`  | `ask`                  | `PENGY_AGENT_MAY_PROVISION`    | `always`, `ask`, `never`. See section 6.                                                                                                                                                                                  |
| `maxRuntimesPerUser` | `3`                    | `PENGY_MAX_RUNTIMES_PER_USER`  | How many computers one person may have (started or joined)                                                                                                                                                                |
| `readyTimeoutSec`    | `60`                   |                                | How long a start waits for the computer to connect. Raise it (for example `120`) where images are pulled cold.                                                                                                            |
| `image`              |                        | `PENGY_COMPUTE_IMAGE`          | The image a computer runs (Docker, Kubernetes): the server's own, or one built on it.                                                                                                                                     |
| `hubUrl`             |                        | `PENGY_COMPUTE_HUB_URL`        | The address a computer uses to reach the server. Often internal (`http://mempengy:47800`), not the public sign-in address.                                                                                                |
| `network`            |                        | `PENGY_COMPUTE_NETWORK`        | Docker: the network the containers join (the server's own network)                                                                                                                                                        |
| `networkRange`       | `10.213.0.0/16`        | `PENGY_COMPUTE_NETWORK_RANGE`  | Docker, with the agent in containers: the addresses each person's isolated network is taken from, 16 each. A `/16` is enough for 4,096 at once, a `/20` for 256. Choose a range that nothing the server has to reach uses |
| `socketPath`         | `/var/run/docker.sock` |                                | Docker: the engine's socket                                                                                                                                                                                               |
| `dockerUrl`          |                        |                                | Docker: an `http://` address of a socket proxy, used instead of the socket                                                                                                                                                |
| `namespace`          | the server's own       | `PENGY_COMPUTE_NAMESPACE`      | Kubernetes: where pods are created                                                                                                                                                                                        |
| `podNamePrefix`      | `workspace-`           |                                | Kubernetes: prefix for stable per-owner pod names (followed by a 16-character owner digest; `PENGY_USERNAME` is set in the pod environment); 1–23 lowercase letters, digits or hyphens, starting with a letter or digit. Stop existing workspaces before changing it. |
| `nodeSelector`       |                        |                                | Kubernetes: labels a node must have                                                                                                                                                                                       |
| `imagePullPolicy`    |                        |                                | Kubernetes: `Always`, `IfNotPresent` or `Never`. Left out, Kubernetes decides from the tag (`Always` for `latest`). The Helm chart sets it from `workspace.image.pullPolicy`, default `Always`.                              |
| `imagePullSecrets`   |                        |                                | Kubernetes: names of image pull secrets                                                                                                                                                                                   |
| `workspaceRoot`      | `/workspace`           | `PENGY_COMPUTE_WORKSPACE_ROOT` | Where projects live on a computer. May name the person: `/homes/{identity.username}/pengy`.                                                                                                                               |
| `idleExitMinutes`    | `30`                   | `PENGY_IDLE_EXIT_MINUTES`      | A started computer stops itself after this long with no request and no running job. `0` means never.                                                                                                                      |
| `profiles`           |                        |                                | Named sizes: `id`, `label`, `memoryMb`, `cpus`. They become container or pod limits.                                                                                                                                      |
| `backing`            |                        |                                | Where each location's files really are (section 8)                                                                                                                                                                        |
| `homeLocation`       |                        |                                | The location whose path becomes `HOME` for a person running as their own ids                                                                                                                                              |
| `minUid`             | `1000`                 |                                | The lowest user id a computer may run as. Never below 1.                                                                                                                                                                  |

`persistWorkspace`, `volumeSize` and `storageClass` are refused with a message: started computers are scratch only, on purpose.

## 6. Who may start a computer, and when

`agentMayProvision` decides what happens when a chat needs a computer and the person has none connected:

| Value    | What happens                                                                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `always` | The first call that needs the workspace (a command, a file, a search) starts one, in any chat. The call waits for it. A start that takes more than half a second shows "Starting a computer for this project" under the transcript. A chat that never touches the workspace starts nothing. |
| `ask`    | The call fails and tells the model to use the `provision_compute` tool. The tool asks the person to approve in the normal approval flow, in every permission mode. Plan mode refuses it.                                                                                                    |
| `never`  | Nothing is started. People can still join computers by hand.                                                                                                                                                                                                                                |

A server that runs commands itself (`solo`, `team`) never provisions: its own machine serves.

Starting is idempotent per person and workspace: two chats, two calls in one turn, or the model and the gate at once start one computer. A start that outlasts `readyTimeoutSec` ends as a `timeout`, and the next call picks the computer up if it arrived meanwhile. No tool call has a time limit of its own while it waits.

When a start fails the model sees a typed reason:

| Code               | Meaning and what to do                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `not_configured`   | `compute.provisioner` is `none` (or the server runs commands itself). Set it, or join a computer by hand.                               |
| `not_permitted`    | The policy is `never`.                                                                                                                  |
| `over_quota`       | The person has `maxRuntimesPerUser` computers already. Raise the limit or have them remove one (Settings > Advanced > Your computers).  |
| `unknown_profile`  | The profile name is not in `compute.profiles`.                                                                                          |
| `offline`          | A computer is attached to the project but not connected right now. It is not replaced by a second one. Check the computer or remove it. |
| `timeout`          | It did not connect within `readyTimeoutSec`. Look at the image pull, the node, and whether the computer can reach `hubUrl`.             |
| `invalid_identity` | The person's sign-in lacks an attribute a path template or `uid`/`gid` needs. The message says what to ask you for.                     |
| `failed`           | The engine or API refused. The message carries its reason (image not found, no capacity, an invalid identity, and so on).               |

## 7. Provisioners

### `process`

Starts the server's own binary as a `compute` child with the join code in its environment, a data folder per person and workspace, and an environment of its own (the server's variables are not passed). The children stop with the server. **It is not isolation**: use it for one person or a trusted group, and set `--acknowledge-shared-trust`.

```yaml
compute:
  provisioner: process
  agentMayProvision: always
```

### `docker`

One container per computer of `compute.image`, on `compute.network`, with `AutoRemove`, limits from the profile, and labels `mempengy.compute=true` and `mempengy.owner=<digest>` (never the person's id).

```yaml
compute:
  provisioner: docker
  agentMayProvision: always
  image: mempengy-work-server:latest
  hubUrl: http://hub:47800
  network: mempengy
  dockerUrl: http://docker-socket-proxy:2375
  readyTimeoutSec: 120
  profiles:
    - { id: standard, label: Standard, memoryMb: 4096, cpus: 2 }
```

Do **not** mount `/var/run/docker.sock` into the server: it gives the server root on the host. Run a socket proxy that allows only the container calls the provisioner makes (create, start, stop, remove: `POST /containers/create`, `POST /containers/{id}/start`, `POST /containers/{id}/stop`, `DELETE /containers/{id}`), and point `dockerUrl` at it. A common proxy is `tecnativa/docker-socket-proxy` with its `CONTAINERS` and `POST` settings on and everything else off. **Not verified**: the exact proxy settings were not run here, so test that a start, a stop and a removal succeed and that listing images or exec is refused. `deploy/docker/compose.yaml` has the hub, Postgres and an opt-in hand-started computer; it does not include a proxy.

### `kubernetes`

One pod per user in `compute.namespace`, named `workspace-<user-digest>`, with `restartPolicy: Never`, no service account token, all capabilities dropped, no privilege escalation, an `emptyDir` named `workspace` for scratch, and labels `app.kubernetes.io/name=mempengy-compute` and `mempengy/owner=<digest>`. After acquiring the user's database lease, the server deletes any existing pod with that name and waits for its removal before creating a replacement. Lease IDs and Kubernetes UID preconditions prevent delayed cleanup from deleting a newer pod. Existing `workspace-<container-id>` and `pengy-agent-<container-id>` pods are released when their leases end. The server uses its own service account (token and certificate read from its pod). The control plane stops idle workspace pods after `idleExitMinutes` (30 by default; 0 disables idle stopping), and removes the pod when its lease ends. There is no fixed maximum pod age.

The provisioner also checks for `Succeeded` and `Failed` Mempengy workspace pods every five seconds and deletes them without a grace period, including terminal pods left by an earlier server. Pending pods, including those waiting for an image, remain subject to the normal startup timeout.

```yaml
compute:
  provisioner: kubernetes
  agentMayProvision: always
  image: registry.example.org/mempengy-compute:1
  hubUrl: http://mempengy.mempengy.svc:47800
  namespace: mempengy
  imagePullSecrets: [registry-pull]
  nodeSelector: { pool: pengy }
  readyTimeoutSec: 120
  profiles:
    - { id: standard, label: Standard, memoryMb: 4096, cpus: 2 }
```

With the Helm chart (`deploy/kubernetes/mempengy`), set `hub.config.compute.provisioner: kubernetes` (see [the Helm guide](./helm-guide.md), `topology-hub-provisioned.yaml`). The chart then adds a `Role` that allows `create`, `get`, `list` and `delete` on `pods` in the namespace where computers run (`hub.config.compute.namespace`, default the release's), bound to the server's service account, and nothing more. It also fills in `image`, `hubUrl` and `namespace` when you leave them out, and mounts the service account token only in this case. Put computers in a separate namespace by setting `hub.config.compute.namespace`; the Role goes there.

Hub pods use separate ephemeral directories. Every server needs PostgreSQL and the same S3-compatible blob store; configure the chart with `database.secretName`, `blob.url` (or the environment), and `preset: kubernetes`. Connect the servers to Postgres directly or through a session pooler: `LISTEN` breaks behind PgBouncer in transaction mode.

**Network policy.** `networkPolicy.enabled: true` makes two policies: one that limits who may reach the server, and one that lets computer pods reach only DNS, the server and (if `networkPolicy.computers.internet` is true) the public internet, never the private ranges, and lets nothing connect in. Add `networkPolicy.computers.extraEgress` for an internal git host. It needs a network plugin that enforces NetworkPolicy. The thinking is in [Appendix A of the Hub plan](./stage-3-hub-plan.md#appendix-a-kubernetes-with-nfs-home-directories-and-oauth2).

**Pod security admission.** A namespace at `baseline` or `restricted` forbids inline `nfs` and `hostPath` volumes. Use `pvc` backing there, bound to a volume you made.

**Not verified**: no cluster was available. The pod request is checked as data against a fake API, the Role was never applied, and the images and chart are first exercised by the `containers` CI job.

## 8. Where files live

A started computer's files are **scratch space**. They go away when the computer stops (idle exit, removal, a crash, a node drain). Three things are durable, and only these:

1. **Git.** Work that is committed and pushed.
2. **Server storage.** Artifacts and uploads, in the database and blob store (`PENGY_BLOB_URL`).
3. **Storage you name.** `compute.backing`, and locations.

### Storage you name

```yaml
authenticators:
  company:
    module: '@mempengy/authenticator-oauth2'
    options: { … }
    attributes:
      username: { claim: sub, as: path-segment, required: true }
      uid: { claim: uid, as: integer, required: true }
      gid: { claim: gid, as: integer, required: true }
locations:
  - { id: home, name: My home folder, path: '/homes/{identity.username}', access: read-write, isolation: scoped }
  - { id: datasets, name: Lab datasets, path: /mnt/datasets, access: read-only, visibleTo: [group:lab-members] }
compute:
  provisioner: kubernetes
  image: registry.example.org/mempengy-compute:1
  hubUrl: http://mempengy:47800
  workspaceRoot: '/homes/{identity.username}/pengy'
  homeLocation: home
  minUid: 1000
  backing:
    home: { nfs: { server: nfs.example.org, path: /export/homes }, subPath: '{identity.username}' }
    datasets: { nfs: { server: nfs.example.org, path: /export/datasets } }
```

- **`locations`** are folders at a path inside the computer. Fields: `id`, `name`, `path` (may hold `{identity.<attribute>}`), `access` (`read-only` or `read-write`), `visibleTo` (`group:<name>`; empty means everyone), `delivery` (`mount`; `stage` is not built), `isolation: scoped` (the backing is per person).
- **`backing`** says where each location's files really are, by location id. Exactly one of `nfs: { server, path }`, `pvc` (an existing claim) or `hostPath`, plus an optional `subPath`. Paths may name the person and `{workspaceId}`. The key `workspace` backs the projects themselves instead of scratch space. The server never reads what backs a location.
- **Provisioner support.** Kubernetes attaches `nfs`, `pvc` and `hostPath`. Docker attaches `nfs` (through the engine's `local` volume driver) and `hostPath`, not `pvc`. At start-up the server stops with a plain message if a location has no backing, is `scoped` but backed by one directory for everyone, is `read-only` but cannot be kept so, or the provisioner (such as `process`) cannot serve locations at all.
- **Identity attributes** come from the sign-in (`attributes` under an authenticator): `string`, `path-segment` (one safe path segment: no slash, `..`, backslash or NUL), or `integer` (with `min`, `max`, `fallback`, `required`, `missingMessage`). Nothing comes from a client or from the model. A person who lacks a required attribute gets your `missingMessage` and no computer. Claims are re-read when a session refreshes; a running computer keeps its identity until it ends.
- **Running as the person.** With `uid` and `gid` in the identity, the pod runs as them (`runAsUser`, `runAsGroup`, `runAsNonRoot`), the container with `User: uid:gid`. A `uid` without a `gid`, a value that is not a whole number, root, and anything below `minUid` are refused before anything is made. Without ids the computer runs as the image's user (1001). Supplementary groups are not passed.
- **Where projects go.** If `workspaceRoot` is inside a delivered location, or `backing.workspace` names storage, project files are on that storage. Otherwise they are scratch.

**Not done**: `stage` delivery, Kerberos tickets, EOS and CephFS keyrings (use your site's CSI driver and name its claim with `pvc`), per-project mounts, and a browse check in the interface (`visibleTo` is applied when a computer starts, so a change of groups reaches a computer when it next starts). **Not verified** against a real NFS server, cluster or engine.

## 9. What people see when files are scratch

You do not need to configure these; they explain what users will report.

- **Unsaved-work guard.** A code chat on a started computer is told to keep its work on a branch of its own (`pengy/<first 8 letters or digits of the chat id>`, or under `git.pushBranchPrefix`), to commit after each change and to push. When the model is about to finish, the server asks the computer for repositories with uncommitted changes or commits no remote has (one read-only `sh` command; no hooks, no network). If there are some, the model is sent back with what is unsaved, twice at most; it is never failed for that. The computer's idle stop also **waits** while such work exists, for `PENGY_UNSAVED_GRACE_MINUTES` (default `240`, `0` for no waiting; environment only, not in the Hub config), then stops anyway.
- **The `outputs/` folder.** A work or code chat on a started computer is told to put files the person should keep in `outputs/` of its main folder. When the model is about to finish, the server lists that folder (files only, four levels deep, hidden files and links skipped, 40 at most), reads each new or changed file (30 MB cap) and stores it as a file artifact of the chat, as the owner and **under the owner's storage limits**. The artifact is named by the path without the extension (folders joined with `›`); a changed file becomes a new version. The model also has a `publish_file(path)` tool. Non-office formats open as a card with Download.
- **Fresh-computer note.** A computer remembers each chat with a small mark file under `<root>/.pengy/chats/`. If a chat has earlier turns and its mark is missing, the model is told once that the computer was started again and its files may be gone. Nothing is cloned or restored.
- **Progress line.** "Starting a computer for this project" while a gate start takes more than half a second.

## 10. Git

Computers never hold a git token. On Desktop, commands run through a local egress proxy with a CA bundle; in containers, git points at the control plane's git address and API calls go through the gateway. Every use is audited (`git_account_uses`, 30 days; never the secret or query strings).

People sign in to git servers (public, administrator-configured, or self-hosted) in **Settings > Connections > Git**, optionally scoped to a path prefix. A chat asks to use an account through the `credential_access` tool.

```yaml
git:
  allowUserCredentials: true # default true; false hides adding and stops use
  allowUserServers: true # default true; false restricts users to public and admin servers
  allowedHosts: [github.com, gitlab.example.org] # default []: no restriction
  requireApproval: true # default true: a chat must be allowed per account
  pushBranchPrefix: 'pengy/' # default unset; must match ^[A-Za-z0-9._-]+\/$
  servers:
    - id: acme-gitlab
      provider: gitlab
      baseUrl: https://gitlab.example.org
      label: Acme GitLab
      oauth:
        clientId: 0b12e4 # public PKCE app; omit clientSecret when public
        # clientSecret: { env: ACME_GITLAB_SECRET } # confidential apps only sign in on a Hub
        # scopes: [api, read_user] # optional override
```

The desktop app reads the same `git` section from `git.yaml` in its config folder (confidential `clientSecret` apps are not offered on standalone desktop; users sign in with a token instead). On a Hub, a misconfigured `git.servers` entry stops startup; on Desktop, the server is shown as misconfigured in Settings. The Hub OAuth callback URI is `{publicUrl}/oauth/git/callback`.

`pushBranchPrefix` is enforced on the server: a push is answered with 403 unless every ref it changes is a branch under the prefix (tags, deleting other branches, or a body that cannot be read are refused). Reads are untouched. Limits: 1200 requests a minute per person; HTTP/1.1 only; no SSH; clients that ignore `HTTPS_PROXY` or pin certificates send no credential and fail (they are never given the secret); a chat's allowance is lost on a server restart. **Not verified** against real GitHub or GitLab.

## 11. Storage limits

```yaml
storage:
  quota: 20GB # per person; a limit left out is no limit
  maxUpload: 500MB
```

They apply to uploads, attachments and the `outputs/` artifacts. A quota is checked before a save and recorded after, so simultaneous uploads can pass it by what is in flight. Blobs saved before the ledger existed count for nobody.

## 12. The sandbox inside a computer

Commands run in a sandbox when the person has it on. On Linux that is bubblewrap, which needs unprivileged user namespaces. Default Docker and Kubernetes seccomp profiles often block them; `doctor` and the engine label say so ("installed but cannot start a sandbox here"). You have two choices: allow user namespaces for compute pods, or set `PENGY_ISOLATION=container` in the computer's environment (the `docker` and `kubernetes` provisioners and the chart set it). Then commands run as they are, the container is the boundary, the per-command network switch does nothing, and the network is whatever your `NetworkPolicy` or egress proxy allows. With the sandbox on and no engine, commands are refused. **Not verified** inside Docker or Kubernetes with their default profiles.

## 13. Operating it

- **Idle and gone.** A started computer exits after `idleExitMinutes`. A started computer (label "Started for this project") that stays away for two minutes is forgotten, so the person's quota is free and the next call starts a new, empty one. A computer a person joined by hand is never forgotten.
- **Crashes.** A computer lost mid-turn ends the turn as "Pengy was cut off" with **Resume where Pengy left off**. Kubernetes terminal pods are removed by the provisioner's sweep. If a nonterminal pod or Docker container is left behind and its lease cannot be recovered, find it by label (`mempengy.compute` for Docker, `app.kubernetes.io/name=mempengy-compute` for Kubernetes).
- **Several servers.** On Postgres, several control processes act as one for sign-in, live chats and runs. A BYOK key is held in memory by the server that took the message and only for that turn, so a run handed to another server has none: BYOK and several servers do not mix yet. Messages sent while a process lost its database connection are not replayed; windows fetch the chat again.
- **Upgrades.** Migrations run under a database lock in one instance while others wait. There is no separate `migrate` command and no protocol skew tolerance yet: upgrade servers and computers together. Computers started by the server use `compute.image`, so update the tag.
- **Health.** Server: `/healthz`, `/readyz`. A compute process has no HTTP server; watch its exit code.
- **Secrets.** Keep join codes and keys out of command lines and logs. Only SHA-256 hashes of credentials are stored. BYOK keys live in memory only, for the turn they were sent with. A computer's own key (`credential` in its data folder) is hidden from commands.

## 14. Known gaps (read before you promise anything)

- No Docker engine, Kubernetes cluster, NFS server or git host has been used in testing. The `containers` CI job is the first real run of the images, chart and compose files.
- Started computers cannot keep files unless you name storage. There is no sleeping and waking with kept files.
- No awake-time limit, no `allowedFor` on profiles, no crash cleanup, no `migrate` command, no compute `/healthz`.
- `stage` delivery of locations, SSH and device-flow git sign-in, a user-visible unsaved-work card, and a secrets check before a push are not built.
- A separate `loop` role is not built; `control` runs the loop.

The authoritative list is the status table in [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md).

## 15. Troubleshooting

| Symptom                                              | Look at                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Server will not start                                | `mempengy-server doctor`: the trust rule, database, blob store, public address, or an invalid `locations`/`backing` (the message names the key). |
| "No compute is connected to this workspace yet"      | `provisioner` is `none` or `agentMayProvision` is `never`, and the person has joined no computer.                                                |
| Start ends as `timeout`                              | Image pull time (raise `readyTimeoutSec`), node capacity, `imagePullSecrets`, `nodeSelector`, and whether the pod can reach `hubUrl`.            |
| Pod is created but never joins                       | `compute.hubUrl` (it must be reachable from the pod, not the public address), a `NetworkPolicy`, the pod's logs.                                 |
| `invalid_identity` ("Your account has no username…") | The authenticator does not map the attribute that a path template or `uid`/`gid` needs.                                                          |
| Pod refused for user id                              | `uid` or `gid` missing or below `minUid`, or the cluster's admission rules forbid the id.                                                        |
| NFS or `hostPath` pod refused                        | Pod security admission; use `pvc` backing.                                                                                                       |
| Commands fail with "cannot start a sandbox here"     | Section 12.                                                                                                                                      |
| A person lost their files                            | Section 8: scratch is not kept. Check git and `outputs/` artifacts, or name storage.                                                             |
| Push refused with 403                                | `git.pushBranchPrefix`.                                                                                                                          |
| Upload refused (413 or 507)                          | `storage.maxUpload` or `storage.quota`.                                                                                                          |
