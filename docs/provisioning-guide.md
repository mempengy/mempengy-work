# Provisioning guide for administrators

How to run Mempengy for several people so that each person's commands, files and browser run on a **computer** of their own, and how to start those computers automatically.

This guide describes what the code does today. Things nobody has run against a real Docker engine, Kubernetes cluster, NFS server or git host are marked **not verified**. Plan to test each of them on a spare namespace or host before relying on it. The design background is in [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md); the sign-in side is in [hub-authentication.md](./hub-authentication.md).

## 1. Terms

The control plane handles sign-in, storage, provisioning and model access. The compute plane runs the agent inside a container for one owner and workspace. Chats in the same workspace share that computer, including its files and processes.

## 2. Choose a deployment

Use `docker` or `kubernetes` for every server. Set `PENGY_PRESET` or `--preset` to choose the default provisioner. The server uses `control` and starts each computer with `compute`. Run `mempengy-server doctor` to check configuration. The browser and Desktop use the same server API.

## 3. What every server needs

| Environment variable               | Purpose                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PENGY_SERVER_TOKEN`               | The single-user token, and what Desktop pairs with                                                                                                   |
| `PENGY_SECRET_KEY`                 | Encrypts stored secrets (git credentials, session state). Without it the form says it cannot save.                                                   |
| `PENGY_DATABASE_URL`               | A Postgres URL for a Hub. Required for more than one server. Use a role without `BYPASSRLS`.                                                         |
| `PENGY_BLOB_URL`                   | Where uploads and artifacts go (`s3://bucket/prefix?endpoint=…`). Default: local files.                                                              |
| `PENGY_PUBLIC_URL`                 | The address people sign in at. It must match the Hub config's `publicUrl`.                                                                           |
| `PENGY_HUB_CONFIG`, `--hub-config` | The Hub config file (YAML), see below                                                                                                                |
| `PENGY_SESSION_KEY`                | Seals secrets the Hub keeps (session state, refresh tokens). Set a long random value and keep it the same on every server, so they survive restarts. |
| `PENGY_NODE_ID`                    | A stable name per server process, used for leases. The chart sets it from the pod name.                                                              |
| `PENGY_DATA_DIR`                   | The server's data folder                                                                                                                             |

The full table of server variables, HTTPS examples and BYOK settings is in [self-hosting.md](./self-hosting.md). Sign-in modules (OIDC, OAuth2, SAML, token) are configured under `authenticators:` in the Hub config; see [hub-authentication.md](./hub-authentication.md).

## 4. How computers join

Control reserves a generation in the database and sends the computer a one-use token in its environment. The computer connects back to the server. Keep the compute image and server on the same release. For a Docker setup provide a private Docker API proxy through `PENGY_DOCKER_URL` or `compute.dockerUrl`.

## 5. The `compute` section

All keys sit under `compute:` in the Hub config. Without a Hub config, the keys marked "env" can be set with environment variables, and everything else keeps its default.

| Key                  | Default                | Env                            | Meaning                                                                                                                    |
| -------------------- | ---------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `provisioner`        | preset                 | `PENGY_PROVISIONER`            | `docker`, `kubernetes`                                                                                  |
| `maxRuntimesPerUser` | `3`                    | `PENGY_MAX_RUNTIMES_PER_USER`  | How many computers one person may have (started or joined)                                                                 |
| `readyTimeoutSec`    | `60`                   |                                | How long a start waits for the computer to connect. Raise it (for example `120`) where images are pulled cold.             |
| `image`              |                        | `PENGY_COMPUTE_IMAGE`          | The image a computer runs (Docker, Kubernetes): the server's own, or one built on it.                          |
| `hubUrl`             |                        | `PENGY_COMPUTE_HUB_URL`        | The address a computer uses to reach the server. Often internal (`http://mempengy:47800`), not the public sign-in address. |
| `network`            |                        | `PENGY_COMPUTE_NETWORK`        | Docker: the network the containers join (the server's own network)                                                         |
| `socketPath`         | `/var/run/docker.sock` |                                | Docker: the engine's socket                                                                                                |
| `dockerUrl`          |                        |                                | Docker: an `http://` address of a socket proxy, used instead of the socket                                                 |
| `namespace`          | the server's own       | `PENGY_COMPUTE_NAMESPACE`      | Kubernetes: where pods are created                                                                                         |
| `nodeSelector`       |                        |                                | Kubernetes: labels a node must have                                                                                        |
| `imagePullPolicy`    |                        |                                | Kubernetes: `Always`, `IfNotPresent` or `Never`. Left out, Kubernetes decides from the tag (`Always` for `latest`). The Helm chart sets it from `computeImage.pullPolicy`, default `Always`. |
| `imagePullSecrets`   |                        |                                | Kubernetes: names of image pull secrets                                                                                    |
| `workspaceRoot`      | `/workspace`           | `PENGY_COMPUTE_WORKSPACE_ROOT` | Where projects live on a computer. May name the person: `/homes/{identity.username}/pengy`.                                |
| `idleExitMinutes`    | `30`                   | `PENGY_IDLE_EXIT_MINUTES`      | A started computer stops itself after this long with no request and no running job. `0` means never.                       |
| `profiles`           |                        |                                | Named sizes: `id`, `label`, `memoryMb`, `cpus`. They become container or pod limits.                                       |
| `backing`            |                        |                                | Where each location's files really are (section 8)                                                                         |
| `homeLocation`       |                        |                                | The location whose path becomes `HOME` for a person running as their own ids                                               |
| `minUid`             | `1000`                 |                                | The lowest user id a computer may run as. Never below 1.                                                                   |

`persistWorkspace`, `volumeSize` and `storageClass` are refused with a message: started computers are scratch only, on purpose.

## 6. Who may start a computer, and when

A submitted turn or an explicit workspace action starts a computer when needed. Control checks the owner's quota and reuses the computer for later turns. A text-only chat starts compute too. The model cannot select a host.

## 7. Provisioners

### `docker`

One container per computer of `compute.image`, on `compute.network`, with `AutoRemove`, limits from the profile, and labels `mempengy.compute=true` and `mempengy.owner=<digest>` (never the person's id). Docker drops all Linux capabilities and enables `no-new-privileges` for these containers.

```yaml
compute:
  provisioner: docker
  image: mempengy-work-server:latest
  hubUrl: http://hub:47800
  network: mempengy
  dockerUrl: http://docker-socket-proxy:2375
  readyTimeoutSec: 120
  profiles:
    - { id: standard, label: Standard, memoryMb: 4096, cpus: 2 }
```


### `kubernetes`

One pod per computer in `compute.namespace`, with `restartPolicy: Never`, no service account token, all capabilities dropped, no privilege escalation, an `emptyDir` named `workspace` for scratch, and labels `app.kubernetes.io/name=mempengy-compute` and `mempengy/owner=<digest>`. The server uses its own service account (token and certificate read from its pod).

```yaml
compute:
  provisioner: kubernetes
  image: registry.example.org/mempengy-compute:1
  hubUrl: http://mempengy.mempengy.svc:47800
  namespace: mempengy
  imagePullSecrets: [registry-pull]
  nodeSelector: { pool: pengy }
  readyTimeoutSec: 120
  profiles:
    - { id: standard, label: Standard, memoryMb: 4096, cpus: 2 }
```

With the Helm chart (`deploy/kubernetes/mempengy`), set `hub.compute.provisioner: kubernetes` (see [the Helm guide](./helm-guide.md), `topology-hub-provisioned.yaml`). The chart then adds a `Role` that allows `create`, `get`, `list` and `delete` on `pods` in the namespace where computers run (`hub.compute.namespace`, default the release's), bound to the server's service account, and nothing more. It also fills in `image`, `hubUrl` and `namespace` when you leave them out, and mounts the service account token only in this case. Put computers in a separate namespace by setting `hub.compute.namespace`; the Role goes there.

More than one replica needs Postgres (`database.secretName`), `persistence.accessMode: ReadWriteMany`, and `preset: kubernetes`; the chart refuses otherwise. Connect the servers to Postgres directly or through a session pooler: `LISTEN` breaks behind PgBouncer in transaction mode.

**Network policy.** `networkPolicy.enabled: true` makes two policies: one that limits who may reach the server, and one that lets computer pods reach only DNS, the server and (if `networkPolicy.computers.internet` is true) the public internet, never the private ranges, and lets nothing connect in. Add `networkPolicy.computers.extraEgress` for an internal git host. It needs a network plugin that enforces NetworkPolicy. The thinking is in [Appendix A of the Hub plan](./stage-3-hub-plan.md#appendix-a-kubernetes-with-nfs-home-directories-and-oauth2).

**Pod security admission.** A namespace at `baseline` or `restricted` forbids inline `nfs` and `hostPath` volumes. Use `pvc` backing there, bound to a volume you made.

**Not verified**: no cluster was available. The pod request is checked as data against a fake API, the Role was never applied, and the images and chart are first exercised by the `containers` CI job.

## 8. Where files live

Control stores settings and the installation manifest in the database. The manifest references owner-scoped blobs. Compute verifies a local copy of skills and plugins before each turn. Conversation checkpoints refer to saved spill files. A warm computer keeps working files between turns.

For an upgrade, drain running chats and back up the database, data directory and blobs. Configure the provisioner and update both roles together. Assign shared legacy installations to their owners explicitly. Reinstall shared skills and plugins for each account that needs them. Move old host project folders to a supported backing location before opening those projects.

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

Computers never hold a git token. A command that runs on a computer with git credentials routed gets `HTTPS_PROXY` pointing at a proxy on the computer, a CA bundle, and dummy `GH_TOKEN`/`GITLAB_TOKEN` values. The proxy carries the connection over the executor channel to the server, which ends TLS with a certificate from its own CA, adds the credential and forwards the request. Every use is audited (`repo_credential_uses`, 30 days; never the secret or query strings).

People add a GitHub token, a GitLab token, or a username and password in **Settings > Advanced > Git credentials**, optionally for one path prefix. A chat asks to use one through the `credential_access` tool.

```yaml
git:
  allowUserCredentials: true # default true; false hides adding and stops use
  allowedHosts: [github.com, gitlab.example.org] # default []: no restriction
  requireApproval: true # default true: a chat must be allowed per credential
  pushBranchPrefix: 'pengy/' # default unset; must match ^[A-Za-z0-9._-]+\/$
```

`pushBranchPrefix` is enforced on the server: a push is answered with 403 unless every ref it changes is a branch under the prefix (tags, deleting other branches, or a body that cannot be read are refused). Reads are untouched. Limits: 1200 requests a minute per person; HTTP/1.1 only; no SSH; clients that ignore `HTTPS_PROXY` or pin certificates send no credential and fail (they are never given the secret); a chat's allowance is lost on a server restart. **Not verified** against real GitHub or GitLab.

## 11. Storage limits

```yaml
storage:
  quota: 20GB # per person; a limit left out is no limit
  maxUpload: 500MB
```

They apply to uploads, attachments and the `outputs/` artifacts. A quota is checked before a save and recorded after, so simultaneous uploads can pass it by what is in flight. Blobs saved before the ledger existed count for nobody.

## 12. The sandbox inside a computer

With full access, commands and file tools can use absolute paths anywhere the non-root user has permission. The image owns the agent under `/app`, including its parent directories and dependencies. A command can interact with the live agent process. Keep credentials on control and restrict the network at the deployment boundary.

Commands run in a sandbox when the person has it on. On Linux that is bubblewrap, which needs unprivileged user namespaces. Default Docker and Kubernetes seccomp profiles often block them; `doctor` and the engine label say so ("installed but cannot start a sandbox here"). You have two choices: allow user namespaces for compute pods, or set `PENGY_ISOLATION=container` in the computer's environment (the `docker` and `kubernetes` provisioners and the chart set it). Then commands run as they are, the container is the boundary, the per-command network switch does nothing, and the network is whatever your `NetworkPolicy` or egress proxy allows. With the sandbox on and no engine, commands are refused. **Not verified** inside Docker or Kubernetes with their default profiles.

## 13. Operating it

- **Idle and gone.** A started computer exits after `idleExitMinutes` of inactivity. A running turn, model request or job keeps it awake. A started computer (label "Started for this project") that stays away for two minutes is forgotten, so the person's quota is free and the next call starts a new, empty one. A computer a person joined by hand is never forgotten.
- **Crashes.** A computer lost mid-turn ends the turn as "Pengy was cut off" with **Resume where Pengy left off**. A container or pod left behind by a server that crashed is **not** found and removed: delete by label (`mempengy.compute` for Docker, `app.kubernetes.io/name=mempengy-compute` for Kubernetes).
- **Several servers.** On Postgres, several control processes act as one for sign-in, live chats and runs. A BYOK key is held in memory by the server that took the message and only for that turn, so a run handed to another server has none: BYOK and several servers do not mix yet. Messages sent while a process lost its database connection are not replayed; windows fetch the chat again.
- **Upgrades.** Migrations run under a database lock in one instance while others wait. There is no separate `migrate` command and no protocol skew tolerance yet: upgrade servers and computers together. Computers started by the server use `compute.image`, so update the tag.
- **Health.** Server: `/healthz`, `/readyz`. A compute process has no HTTP server; watch its exit code.
- **Secrets.** Keep join codes and keys out of command lines and logs. Only SHA-256 hashes of credentials are stored. BYOK keys live in memory only, for the turn they were sent with. A computer's own key (`credential` in its data folder) is hidden from commands.

## 14. Known gaps (read before you promise anything)

- No Docker engine, Kubernetes cluster, NFS server or git host has been used in testing. The `containers` CI job is the first real run of the images, chart and compose files.
- Started computers cannot keep files unless you name storage. There is no sleeping and waking with kept files.
- No awake-time limit, no `allowedFor` on profiles, no crash cleanup, no `migrate` command, no compute `/healthz`.
- `stage` delivery of locations, SSH and device-flow git sign-in, a user-visible unsaved-work card, and a secrets check before a push are not built.

See the [compute-plane spike](./compute-plane-agent-spike.md) for design background.

## 15. Troubleshooting

| Symptom                                              | Look at                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Server will not start                                | `mempengy-server doctor`: the trust rule, database, blob store, public address, or an invalid `locations`/`backing` (the message names the key). |
| Start ends as `timeout`                              | Image pull time (raise `readyTimeoutSec`), node capacity, `imagePullSecrets`, `nodeSelector`, and whether the pod can reach `hubUrl`.            |
| Pod is created but never joins                       | `compute.hubUrl` (it must be reachable from the pod, not the public address), a `NetworkPolicy`, the pod's logs.                                 |
| `invalid_identity` ("Your account has no username…") | The authenticator does not map the attribute that a path template or `uid`/`gid` needs.                                                          |
| Pod refused for user id                              | `uid` or `gid` missing or below `minUid`, or the cluster's admission rules forbid the id.                                                        |
| NFS or `hostPath` pod refused                        | Pod security admission; use `pvc` backing.                                                                                                       |
| Commands fail with "cannot start a sandbox here"     | Section 12.                                                                                                                                      |
| A person lost their files                            | Section 8: scratch is not kept. Check git and `outputs/` artifacts, or name storage.                                                             |
| Push refused with 403                                | `git.pushBranchPrefix`.                                                                                                                          |
| Upload refused (413 or 507)                          | `storage.maxUpload` or `storage.quota`.                                                                                                          |
