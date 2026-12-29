# Stage 3: roles, the workspace executor and deployment

How the server splits into roles, how a computer joins and is started, and what each step of Stage 3 built. It began as a design spike and was kept up to date as each step was built, so it has two layers: the design sections (Summary to Decisions) explain why, and the "as built" sections say what exists and what was left out. Administrators should start with [provisioning-guide.md](./provisioning-guide.md). The plan it grew from is [stage-3-hub-plan.md](./stage-3-hub-plan.md).

## Status

| Area                                                  | State                                                                          | Where to read                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------- |
| Executor seam (`Workspace` families and op table)     | Built                                                                          | Step 1 as built                             |
| Remote executor, `compute` role, join tokens          | Built                                                                          | Steps 2 and 4 as built                      |
| Leases, fencing, cut-off runs and resume              | Built                                                                          | Step 3 as built                             |
| Roles, presets, `doctor`, health, images, CI smoke    | Built                                                                          | Step 4 as built                             |
| Linux sandbox (bubblewrap, container isolation)       | Built; no Landlock fallback                                                    | Step 5 as built                             |
| Git credentials (egress proxy, audit, policy)         | Built; no device-flow sign-in, helper or SSH                                   | Step 6 as built                             |
| On-demand compute (`provision_compute`, gate)         | Built                                                                          | Step 7 as built, "The gate"                 |
| Docker and Kubernetes provisioners                    | Built, never run against a real engine or cluster                              | Step 4 as built, "Projects on the computer" |
| Shared state and replicas on Postgres                 | Built, tested with two real processes                                          | Step 8 as built                             |
| Projects on the computer                              | Built                                                                          | Projects on the computer                    |
| Locations, identity attributes, running as the person | Built for `mount` delivery                                                     | Locations and the person's own identity     |
| Temporary computers (scratch only)                    | Built: unsaved-work guard, `outputs/` sync, fresh-computer note, progress line | Projects on the computer, "Scratch space"   |
| Separate `loop` role, LLM proxy, MCP gateway          | Not built. `control` runs the loop.                                            | Roles, Estimate and order                   |
| `stage` delivery of locations                         | Not built                                                                      | Locations, "Not done"                       |
| Awake-time limit (decision 5), profile `allowedFor`   | Not built                                                                      | Step 7, "Not done"                          |
| Crash cleanup of started containers and pods          | Not built; labels let an administrator do it by hand                           | Step 4, "Provisioners: not done"            |
| `migrate` command, protocol skew tolerance            | Not built                                                                      | Step 4, "Not verified here"                 |
| Compute `/healthz`                                    | Not built; a supervisor watches the exit code                                  | Step 4, "Not verified here"                 |
| Job output and kill across servers by job id          | Not built                                                                      | Step 8, "Not done"                          |
| BYOK with several servers                             | Not built; a run needs the server holding the key                              | Step 8, "Not done"                          |
| Quota reconcile, SAML replay memory across servers    | Not built                                                                      | Hub plan, "As built"                        |
| Unsaved-work card, secrets check before a push        | Not built                                                                      | Projects on the computer                    |
| Helm chart for every topology and authenticator | Built (`docs/helm-guide.md`); rendered and parsed in tests, never installed on a cluster |
| Run on a real cluster, NFS, Docker engine, git host   | Never done. Pod and container requests are checked as data against a fake API. | Each "Not run here" line                    |

Wording used below: "Not done" lists were true when each step was written; the table above is the current state, and the later sections correct earlier ones.

## Summary

- **Three roles, one artifact.** `control` (auth, stores, the client API, keys), `loop` (the agent loop and run coordination) and `compute` (the workspace: shell, files, search, git, jobs, the headless browser). `all` means control and loop plus compute in the same process (a built-in `local` compute profile), and is what the single-user server and Desktop do today. Roles are a set, and where compute runs is a property of the compute profile, so a Hub with a provisioner configured can still run `all`. The topology is chosen by configuration, not by building different programs.
- **The seam is a workspace executor, not `RunDeps.agent`.** The first spike cut at `AgentService` and pushed the whole loop into compute. That put the checkpointer, thread metadata, artifacts and the model keys on the far side, which is where most of its 12 to 16 weeks went. The workspace-touching code is four narrow families (exec, files, search, jobs), so cutting there keeps the loop beside the stores and sends only workspace work across.
- **Security improves.** Compute holds no model keys, no BYOK keys, no connector tokens and no database access, and it never calls the Control Plane for data. Its one request is for a git credential, released per use after the user approves it. In the first spike's design a run token reached the same process that runs the user's shell.
- **The estimate does not drop much.** First release (the executor, the compute role, leases, deployment) is 10 to 14 engineer-weeks, against 12 to 16 before. What changed is the content: the LLM proxy, the MCP gateway and the Control Plane clients (about 8 to 11 weeks in the old plan) leave the first release, and the executor work, which the old plan did not have, plus the deployment work that used to sit unestimated in 3.4 and 3.5, come in. A separate `loop` role and shared state are later increments.
- **Cost the executor adds:** about 17 files in the agent, tools, checks, search and diagnostics code use `node:fs` directly, and prompt building reads workspace files (the repo map at run start, scoped instructions as paths are touched). Each becomes an executor call. This is the main uncertainty.
- **High availability is designed in, shipped later.** The lease and fencing fields go into the executor protocol now, because they are costly to add afterwards. Failover means an interrupted turn that resumes from its checkpoint, not a live handoff, since tool calls are not idempotent.

## Roles

| Role      | Owns                                                                                                                                                | Holds                                                 | Scales by                                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| `control` | Authentication and sessions, the stores (database, blobs), the client HTTP and WebSocket API, policy and admin, provisioning, the LLM and MCP keys. | All user data and all credentials.                    | Replicas behind a load balancer.             |
| `loop`    | `RunCoordinator`, `AgentService`, prompts, model calls, checkpoints, the document, comment, chat and memory tools, and the lease for each run.      | The model keys needed for its runs.                   | Replicas; one holds each run's lease.        |
| `compute` | One user's workspace: shell, files, search, git, LSP, background jobs, snapshots, the headless browser, stdio MCP servers.                          | The workspace and a runtime credential. Nothing else. | One runtime per workspace; sleeps when idle. |

Rules:

- **Direction of trust.** `control` and `loop` are trusted. `compute` is not: it runs the user's commands and whatever the model decides to run.
- **Direction of calls.** Compute dials out to the Control Plane and then answers requests, like a server over that connection. It issues no requests of its own: only `hello`, heartbeat, result frames and pushed events (a job ended, a browser screencast frame), plus one narrow request, `credential.get`, for a git credential (see Git credentials). It cannot ask for data or models, and the only secret it can ask for is a git credential, per use and after approval.
- **Co-location.** `loop` runs inside `control` in the first release (`roles: [control, loop]`). A separate `loop` process is a scaling option. Keeping it a role in the code and configuration avoids a rewrite later, and costs little now.
- **Roles and placement are separate.** `roles` is the set of services one process runs. Where compute runs is a property of its profile: a built-in `local` profile runs it in this process or as child processes, and a provisioner module runs it elsewhere. `all` is shorthand for `[control, loop]` plus the `local` profile. A Hub can offer a `local` profile beside a Kubernetes one.
- **Enforcement.** A test boots each role with only the dependencies it may use and fails on any import or call outside them. CI also runs the main suites against the split topology, not only `all`.

## Topologies and presets

A preset only fills in role and store defaults. Any value can be overridden.

| Preset       | Roles and processes                                      | Compute                                    | State                           | Needs             |
| ------------ | -------------------------------------------------------- | ------------------------------------------ | ------------------------------- | ----------------- |
| `solo`       | One process, `roles: all`                                | In process                                 | SQLite, local files             | Nothing           |
| `team`       | One Hub container, `roles: all`                          | Child processes, as the sandbox does today | SQLite or Postgres, a volume    | A volume          |
| `docker`     | Hub container plus Postgres                              | One container per workspace (provisioner)  | Postgres, volume or S3          | The Docker socket |
| `kubernetes` | Several control+loop replicas, optionally separate loops | One pod per workspace (provisioner)        | Postgres (shared), S3 for blobs | Helm chart        |

Further provisioners (SLURM, MicroVM) are admin or community modules, as the plan says. A preset counts as supported only when its example passes a smoke test in CI: sign in, run a chat that uses the shell, kill the compute, see the turn marked interrupted and resume it.

**Trust rule for the `local` profile.** With `local`, users' commands run as child processes in the Hub's own container, inside its trust domain: a command could read the Hub's environment, keys and database, and other users' workspaces. So `local` (the `solo` and `team` presets) is for one user, or a trusted group in one organization. A Hub with more than one user and a `local` profile refuses to start unless the config says `acknowledgeSharedTrust: true`, and `doctor` explains why. Untrusted users need a container provisioner. The Linux sandbox below narrows what a command can reach, but it is not a boundary between users.

The real keys are in [provisioning-guide.md](./provisioning-guide.md). In short, roles and the preset come from `--roles` and `--preset` (or `PENGY_ROLES` and `PENGY_PRESET`), and everything about starting computers sits under `compute:` in the Hub config. The module-based `profiles` with `module: '@mempengy/provisioner-docker'` that an earlier draft showed here was not built: the provisioners are bundled and chosen with `compute.provisioner`.

A compute runtime started by hand joins a Hub: `PENGY_JOIN_TOKEN=<single-use token> mempengy-server --roles compute --join https://hub.example`. This is the same path a provisioner uses to start one, which keeps bring-your-own-machine and managed compute on one code path.

### What a deployment looks like

- **`docker`.** A Compose file with `hub` (`roles: [control, loop]`), `postgres` and optionally MinIO. The Hub mounts the Docker socket. When a user opens a workspace, the Docker provisioner starts a container from the compute image on the same network, with `HUB_URL` and a single-use join token in its environment. The container dials the Hub, exchanges the token for its runtime credential and starts answering requests.
- **`kubernetes`.** The same flow. The Hub's service account creates a pod for each workspace, with scratch space and any mounts the administrator named, and a network policy lets the pod reach only the Hub service. [Appendix A](./stage-3-hub-plan.md#appendix-a-kubernetes-with-nfs-home-directories-and-oauth2) works through the RBAC and policy files.
- **Where compute finds the Hub.** `compute.hubUrl` is the address compute uses. It is often internal (`http://hub:47800`, a cluster service name, a head-node address) and differs from the public sign-in URL.
- **Docker socket.** Mounting it gives the Hub root-equivalent control of the host. The docs and the example recommend a socket proxy that allows only create, start, stop, list and remove, or rootless Docker. Kubernetes avoids this with a namespaced role.
- **Bring your own machine.** No provisioner: an admin issues a join token and starts the runtime by hand. It uses the same channel.

## The seam: the workspace executor

### Where the workspace is touched

Four families, each already a narrow class or interface:

| Family     | Code today                                                                                                                                                                                                | Surface                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **exec**   | `SandboxManager.execute` over `SandboxProvider` (`sandbox/index.ts`, `sandbox/types.ts`). `SandboxProvider` is already a registry of engines, and its comment lists cloud providers as intended.          | `execute(req, policy)`, `spawn(req, policy)` with `ExecRequest {command, cwd, env, timeoutSec, maxOutputBytes, signal, interactive}` |
| **files**  | The `deepagents` backend built in `agent/agent-factory.ts`: a `GuardedFilesystemBackend` for the workspace, composed by `ProjectBackend` with fixed routes for spilled history, skills and added folders. | `lsInfo`, `read`, `readRaw`, `grepRaw`, `globInfo`, `write`, `edit`, optional `uploadFiles` and `downloadFiles`                      |
| **search** | `SearchService` (`search/`): ripgrep, a node fallback, ast-grep.                                                                                                                                          | `backend()`, `astGrep()`                                                                                                             |
| **jobs**   | `JobManager` (`jobs.ts`), on top of `SandboxManager`.                                                                                                                                                     | `start`, `output(id, from)`, `list`, `get`, `kill`, `killThread`, `listeningPorts`, `onEnd`                                          |

Because the backend already routes by path prefix, only the workspace route (and added folders) goes remote. The `/conversation_history/` and `/large_tool_results/` spill routes and the skills routes stay on the loop side. That removes the first spike's open question about skills delivery for reading. Running a script that lives in a skill is a separate case (see decisions).

### Where the tool logic stays

The tools in `agent/tools/` wrap those families with logic that has nothing to do with where the workspace is: permission and network approval (`permissions.ts`, `NetworkApprovals`), output shaping (`shapeShellOutput`, `BASH_MAX_CHARS`), stale-edit rules (`file-stamps.ts`), hints for failed edits, and progress events. That logic stays with the loop. This also dissolves two items the first spike marked "Redesign": `NetworkApprovals` and `allowedCommands` are synchronous reads, and they stay in-process with the loop, and the eight synchronous `threads.cached*` reads never cross a process boundary.

### Placement by tool

From `coreTools` (`core-tools.ts`) and the tool files. "Executor" means the tool runs in the loop and its workspace work goes through the executor.

| Tools                                                                                                                                                                                   | Placement       | Notes                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash`                                                                                                                                                                                  | Loop, exec      | Approval, sandbox choice and output shaping stay in the loop.                                                                                                                                                                                                                       |
| `bash_start`, `bash_output`, `bash_status`, `bash_kill`                                                                                                                                 | Loop, jobs      | Jobs live in compute and die with it.                                                                                                                                                                                                                                               |
| `run_checks`                                                                                                                                                                            | Loop, exec      | `checks/` detects and runs project checks; its file detection reads the workspace directly.                                                                                                                                                                                         |
| `search`, `find_files`, `ast_search`                                                                                                                                                    | Loop, search    | Results capped on the compute side.                                                                                                                                                                                                                                                 |
| `multi_edit` and the `deepagents` file tools (list, read, write, edit, glob, grep)                                                                                                      | Loop, files     | `GuardedFilesystemBackend` logic (stale-file guard, read-only folders) runs on the compute side, next to the files.                                                                                                                                                                 |
| `read_document`                                                                                                                                                                         | Loop, files     | Reads and parses office and PDF files with `node:fs` directly. Parse on compute, send text.                                                                                                                                                                                         |
| `artifact_create`, `artifact_edit`, `artifact_read`, `artifact_list`, `artifact_rename`, `artifact_section`, `artifact_lint`, `artifact_claim`, `artifact_release`, `artifact_comment*` | Loop            | Stores only. No change.                                                                                                                                                                                                                                                             |
| `chat_list`, `chat_read`, `chat_search`                                                                                                                                                 | Loop            | Thread and transcript stores.                                                                                                                                                                                                                                                       |
| `ask_user`, `exit_plan`, `use_tools`, `propose_instructions`                                                                                                                            | Loop            | No workspace.                                                                                                                                                                                                                                                                       |
| `connector_*`, `plugin_*`, `marketplace_*`, `skill_*`, `extensions_list`                                                                                                                | Loop (settings) | Must not run in compute. The agent never changes the permission matrix.                                                                                                                                                                                                             |
| Remote MCP tools                                                                                                                                                                        | Loop            | OAuth tokens stay in control.                                                                                                                                                                                                                                                       |
| stdio MCP tools                                                                                                                                                                         | Compute         | They run user-chosen commands.                                                                                                                                                                                                                                                      |
| Feature `browser`                                                                                                                                                                       | Compute         | A real browser must reach the workspace's dev server. `browser/server` has an Electron implementation and a headless one (`headless-manager.ts`, Chromium over CDP) behind one interface (`contract.ts`). The headless one moves to compute and pushes screencast frames as events. |
| Features `worker`, `huddle`                                                                                                                                                             | Loop            | They start runs and hold claims; they use the executor for git worktrees. They share the user's runtime and workspace with the main chat, isolated by worktree directory. Only `worker/server/store.ts` uses `node:fs` and `execFile` directly; `huddle` has no direct use.         |
| Feature `computer`                                                                                                                                                                      | Not in a Hub    | Controls the desktop windows of the machine it runs on.                                                                                                                                                                                                                             |
| Features `flow`, `html`, `visuals`, `office`, `a2ui`                                                                                                                                    | Loop            | `core-stores` only. Any that render or export with a browser or a converter need a per-feature look.                                                                                                                                                                                |

### Keeping dispatch out of tools

Tools must not know whether the workspace is local or remote, and adding a tool must not mean writing dispatch. Tools already receive their dependencies as arguments (`shellTools({ sandboxManager, … })`, `jobTools(jobs, …)` and `searchTools(search)` in `core-tools.ts`), so swapping an implementation is wiring, not a rewrite.

1. **A `Workspace` interface** with the four families (`exec`, `files`, `search`, `jobs`). Tools depend only on it.
2. **One op table** declares every operation: its name, argument and result schemas, and a `kind` (`read`, `write`, `stream` or `job`). The `kind` decides the retry rule (reads may be retried, writes never) and the fencing check, so a tool author never handles at-most-once or epochs.
3. **Generic dispatch, written once.** `RemoteWorkspace` on the loop side is a proxy generated from the table. The compute-side dispatcher is a loop over the same table that calls a `LocalWorkspace`. `LocalWorkspace` is also what `all` calls directly, so each primitive has one implementation.
4. **Effect.** A tool built from primitives needs no change on either side. A new primitive is one table entry and one implementation, and the types fail the build if either half is missing.
5. **Tools that must live in compute** (stdio MCP, the browser, language servers) use one generic `workspace.invoke(name, args)`. The feature ships a compute-side handler beside its tool definition, and the dispatcher is written once. The feature host needs a per-role entry point for this, which it does not have today.
6. **Enforcement.** A boundary test in the style of `tests/database-boundary.test.ts` forbids `node:fs` and `SandboxManager` imports under `agent/tools/`. The 17 direct-filesystem files are the debt to clear, and the test keeps new tools from adding to it.

### Direct filesystem uses to convert

A grep of `node:fs` in `agent/`, `agent/tools/`, `agent/documents/`, `checks/`, `diagnostics/`, `search/`, `change-tracker.ts`, `git.ts` and `git-state.ts` finds 17 files with direct reads or stats. The ones the agent loop depends on:

- `agent/scoped-instructions.ts` (nine hits): a code-mode middleware (`agent-factory.ts`) that finds `AGENTS.md` and similar files for the paths the agent touches, as it touches them. It cannot be fetched once at run start. Either it becomes an executor read per touched path, or the lookup runs on the compute side next to the file tools and returns the text. The second avoids a round trip per read.
- `agent/tools/doc-tools.ts`, `agent/tools/edit-tools.ts`, `agent/file-path-normalizer.ts`, `agent/workspace-path.ts`, `agent/file-stamps.ts`, `agent/guarded-backend.ts`: path safety and file access. Moves to the compute side as the executor's files family.
- `checks/detect.ts`, `checks/java.ts`, `diagnostics/index.ts`: project detection and language servers. Compute side.
- `search/*`, `change-tracker.ts`, `git-state.ts`: compute side; results are small.
- Prompt context: `agent/prompt-context.ts` calls `repoMap(dir)` (`repo-map.ts`), which reads the workspace when the prompt is built. One `workspace.context` executor call at run start can return the repo map. `git-state.ts` is read in places not traced here.

**Step 1 as built.** The `Workspace` interface (`packages/core/src/workspace/`) has ten families: `exec`, `files`, `search`, `jobs`, `panel` (what the Files tab does with a folder), `context` (repo map, project notes, nested instructions, checks, JDK, diagnostics plan, real path, folder-relative path), `snapshots`, `tracker`, `git` and `tree`. `ops.ts` holds the op table, typed so a missing or stale entry fails the build. `createLocalWorkspace` is the in-process implementation. `tests/workspace-boundary.test.ts` forbids file-system, process and folder-reader imports in the tools and in the loop files that used to read the folder.

Left for later steps, on purpose:

- `folder-actions.ts` and `open-folder.ts`: they act on the user's own computer (installed apps, the folder picker), not on the workspace, so they stay with the window and never move to compute.
- `jobs.ts`, `listening-ports.ts`, `sandbox/` and `git.ts`: the implementations behind the families, which run on the compute side as they are.
- `agent/guarded-backend.ts`, `agent/file-stamps.ts` and `agent/folder-paths.ts`: the compute-side half of `files`. The stale-file record is keyed per chat and reads the chat from the run's context; a remote request must carry the chat id and the compute side must set it.
- `features/lsp`, the browser and `worker/server/store.ts`: features that run in compute through `workspace.invoke` once the feature host has a per-role entry point (step 4).

Path confinement (`inWorkspace`, `workspace-path.ts`) must run on the compute side, where `realpath` can follow links that exist there. The loop must never trust a path check it did itself.

## Executor protocol

One connection per runtime, dialed out by compute, carrying request frames from the Control Plane side and reply frames from compute. The existing Stage 2 transport (`RemoteTransport`) already has HTTP RPC plus a reconnecting WebSocket, but streaming in both directions and binary chunks were not verified against it, so treat reuse as an open question.

Every request carries:

| Field                  | Meaning                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | Unique per request; replies and cancels refer to it.                                                                            |
| `runId`, `chatId`      | For logging and per-run state (file stamps, job ownership).                                                                     |
| `epoch`                | The lease epoch of the loop that sent it (see below). Compute rejects a lower epoch than the highest it has seen for that chat. |
| `family`, `op`, `args` | For example `exec.run`, `fs.read`, `search.text`, `jobs.start`.                                                                 |
| `deadline`             | Absolute time after which compute abandons the work.                                                                            |

Behaviour:

- **Streaming output.** `exec.run` and `jobs.output` return chunks `{id, stream: 'stdout' | 'stderr', offset, bytes}` and a final `{id, exitCode, truncated, blockedHint}`. `maxOutputBytes` is enforced in compute so a runaway command cannot flood the channel. `jobs.output(id, from)` already works by offset, which suits resumption.
- **Large results.** Reads are paged (`offset`, `limit`, as `read` already is). Files over a size limit and binary content move in chunks, or by blob reference when a blob store is shared. The loop's own spill routes for oversized tool results stay local.
- **Cancellation.** `cancel {id}` maps to `ExecRequest.signal`. Compute kills the process group and replies once. A lost connection does not cancel anything at once: execs and jobs keep running for a grace window, and a reconnect inside it resumes them (see Connectivity).
- **At most once for anything that writes.** If the connection drops after a request was sent, the loop reports "interrupted, outcome unknown" to the model and does not resend `exec.run`, `fs.write`, `fs.edit` or `jobs.start`. Reads and searches may be retried. Compute remembers the last `id`s it executed so a replay after a reconnect is answered from memory.
- **Version.** `hello {apiVersion, runtimeId, capabilities}` on connect. The Control Plane refuses an incompatible `apiVersion` and says why in plain words. `capabilities` lists the executor families and options the runtime offers, so older compute images keep working with newer control, within one version of skew.
- **Authorization.** The runtime credential identifies one runtime, bound at spawn or join to one user and one workspace. Control dispatches to a runtime only for chats owned by that user. The credential authorizes this channel and nothing else.
- **Exec is a job.** `exec.run` is implemented as a foreground job: compute starts it and buffers its output, and the loop reads it by offset, as `jobs.output(id, from)` already works. One mechanism then serves both, and a dropped connection does not lose output.
- **Connectivity.** Compute needs outbound access only: one WebSocket over 443, with requests going down it and replies coming back up. No inbound port is needed, so a runtime can sit behind NAT. It pings every 20 to 30 seconds so NAT and proxy idle timers do not drop the connection, reconnects with backoff, and honours `HTTPS_PROXY`. `hubUrl` must be reachable from compute.
- **Reconnect window.** For a grace window after a drop (30 seconds as a starting proposal), compute keeps running execs and jobs and keeps their output. A reconnect resumes streams from the last offset. Past the window, execs are killed and the loop reports "interrupted, outcome unknown".
- **Pushed events.** Compute may push events up the channel without being asked: a job ended, and screencast frames from the browser feature (`headless-manager.ts` already hands frames to an `emitFrame` callback). These are one-way notifications; compute can report but not fetch. No inbound path into compute is needed. The headless browser reaches a dev server from inside compute, and the user sees the page through those frames. No feature found by a grep of `listeningPorts` users sends a user straight to a workspace port. Direct inbound listeners are not recommended: they add an attack surface on the side that runs untrusted code, need an address and TLS per runtime, fail across NAT, and still need the Hub to proxy traffic to enforce per-user access.

## Leases, fencing and failure

Nothing like a lease exists in the code today. `SessionStore.orphanedRuns` (and `TranscriptStore.orphanedRuns`) marks runs left open by a dead process as interrupted at startup, which is the single-process version of what is needed.

**Design:**

- **Run lease.** A row per chat: `(chatId, holderId, epoch, expiresAt)`. A loop takes it at run start with an atomic update that increments `epoch`, renews it on a heartbeat, and drops it at run end. Another loop may take an expired lease. That is the only way a run changes hands.
- **Fencing.** Every write made on behalf of a run carries the run's `epoch`. The stores that accept loop writes (checkpoints, transcript and event appends, artifact versions, thread metadata) compare it with the current lease row in the same transaction and refuse a lower one. The executor does the same on the compute side. A loop that lost its lease, for example after a long pause, can then do no damage.
- **Failover.** A new holder finds the chat's run open, marks the turn interrupted, and offers **Resume where Pengy left off** from the last checkpoint, as the plan describes. Tool calls are not idempotent (a shell command may have half run), so a live takeover that re-issues the pending call is not offered.
- **Single process.** With SQLite and one process the lease is trivially held, and the fencing check costs one comparison. The protocol fields are present in every topology so nothing changes when a topology grows.

**Failure matrix:**

| What fails                             | What happens                                                                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compute container dies mid-turn        | Executor channel closes; in-flight non-job requests fail with "interrupted, outcome unknown"; the turn is marked interrupted; resume from the checkpoint after the provisioner starts a new runtime. Jobs are lost. |
| Loop process dies                      | Lease expires; another loop (or the same one after restart) marks the turn interrupted; compute sees no requests, and its heartbeat to control continues.                                                           |
| Control replica dies                   | Windows reconnect to another replica and replay events from their last `seq`. Runs on that replica's loop follow the loop case.                                                                                     |
| Network split between loop and compute | Same as compute dying from the loop's view; compute abandons requests past their `deadline` and stops accepting a lower epoch.                                                                                      |
| Database unavailable                   | Writes fail; the run pauses at the next checkpoint write and the turn ends as interrupted. No in-memory-only continuation.                                                                                          |
| Client socket drops                    | The client reconnects with its last `seq` and replays.                                                                                                                                                              |

### Tests that matter

- **Kill mid-edit.** Kill compute while the agent is part-way through a multi-file edit. Expect: the turn is marked interrupted; the model is told "outcome unknown"; on resume it re-reads before editing (the stale-edit guard state died with the runtime, so it must); the files end consistent, with the half-applied edit visible in the transcript and in git status.
- **Kill the loop** during a long command, and **partition** loop from compute: no stale-epoch write lands.
- **Reconnect inside the grace window** keeps a running command and its output.
- **Per-preset smoke test** in CI, as above.

## Events and replay

What exists: `SessionStore` (`sessions.ts`) gives every event a per-chat `seq`, saves it to the transcript except for the `NOT_SAVED` and `TRANSIENT` types, folds it into live state, and sends it to attached windows. A window that reloads asks for a snapshot and carries on from there.

Gaps for more than one process:

- `seq` and the `highest` counter live in one process's memory, and a chat's live state while it is running or waiting for approval "exists nowhere else".
- Sinks (attached windows) are in-process. The `EventBus` interface exists with an in-memory implementation only.

Design:

- **`seq` comes from the store that persists the event**, not from a process counter, so every replica agrees on order. Replay is "read the transcript after seq N". Live delivery is the `EventBus`. A window attaches with `afterSeq` and gets the missing events, then the live stream. Transient events (drafts, model status) are not replayed, as today.
- **Live state of a busy chat** needs a home beyond one process's memory. Two options: route every window's traffic for a chat to the replica that holds the run's lease (sticky routing, small change, still a single point per chat), or keep a compact run-state record in shared state that any replica can serve a snapshot from. Recommendation: sticky routing first, shared record when a customer needs it.
- Executor output chunks are not chat events. They have their own per-request offsets (see protocol), and the loop turns them into the same tool events it emits today.

## Shared state

Required once more than one control or loop process exists. The four interfaces in `apps/server/src/state/` (`SessionStore`, `PairingStore`, `EventBus`, `KeyStore`) have in-memory implementations only. Add leases and the chat run-state record to that set.

**Proposal: Postgres as the only shared dependency.**

- Sessions, pairing codes and leases are tables. `PairingStore.take` must stay atomic, and leases use the atomic increment above.
- The event bus uses `LISTEN` and `NOTIFY`. A notification payload is limited in size, so publish the chat id and `seq`, and have receivers read the rows.
- Blobs: local volume for `team`, S3 (done in 3.2) for `docker` and `kubernetes`.
- No Redis, queue or etcd. This is the main thing that keeps a self-hosted deployment small.
- `KeyStore` stays in memory by design (a BYOK key must never reach a database). With several replicas, a run that needs a BYOK key runs on the replica that holds the client's socket.
- **Runtime affinity.** Compute connects through the load balancer and lands on any replica, and the loop that holds a run's lease may be on another. Relaying every output chunk between replicas wastes bandwidth. Instead, shared state records which replica holds each runtime's socket, and a run start that arrives elsewhere is forwarded once to that replica, which takes the lease. **Conflict:** a BYOK run must run where the key is. If that is not where the runtime's socket is, the executor frames must be relayed between replicas. So the relay path is needed anyway, and affinity makes it the exception. Not an issue in the first release, which has one replica.

Nothing here was built or tested; Postgres `LISTEN` behaviour behind a pooler (such as PgBouncer in transaction mode) is a known problem and must be checked in the design.

## Deployment

- **Images.** The Dockerfile already skips the Electron binary (`ELECTRON_SKIP_BINARY_DOWNLOAD=1`) and installs Chromium and git in the single runtime image, so the server image does not carry Electron. What it does carry is everything for every role. Recommendation: `solo` and `team` keep one image. For `docker` and `kubernetes`, publish a separate compute image (workspace tooling, Chromium, git, language runtimes), because it is the image administrators extend with their own toolchains, and a control image without Chromium and build tools.
- **One entry point.** `--roles` or `PENGY_ROLES`, defaulting to `all`. Heavy parts load only for the roles that use them, as the AWS SDK now does for S3.
- **Fail fast, say why.** A `doctor` command and the same checks at startup: database and blob store reachable, compute can see each location path, provisioner usable, public URL matches the sign-in callbacks. Each failure is one plain sentence with a next step. `/healthz` and `/readyz` per role for Compose and Kubernetes.
- **Upgrades.** Migrations run under a database lock in one instance while others wait. A `migrate` command is available as a separate job. Roles tolerate one version of protocol skew, so a rolling upgrade works.
- **Join tokens.** Single-use, scoped to a user or pool, short-lived. A runtime exchanges one for its runtime credential on first connect. Never a long-lived secret.
- **Examples.** A `compose.yaml` per preset and the Helm chart, each covered by the CI smoke test described above.

## Linux sandbox

Today the engines in `sandbox/` are Seatbelt (macOS) and an unsandboxed local runner; a code comment lists Linux engines as future work. On Linux, then, a command's network switch, read-only folders and denied read paths are not enforced by anything, and the network approvals that depend on them would not mean what they say. `SandboxManager` is already a fail-closed router over `SandboxProvider`s, so a Linux engine slots in beside Seatbelt using the same policy (network on or off, writable paths, denied read paths).

- **Decision:** support a Linux sandbox. First engine: bubblewrap, behind `SandboxProvider`.
- **Where it applies:** Desktop on Linux, `solo` and `team` on a VM or bare-metal host, and any compute image where the needed namespaces are allowed.
- **Inside containers it may not work as is.** Bubblewrap needs unprivileged user namespaces, which the default Docker and Kubernetes seccomp profiles commonly block. Two ways out: the admin allows namespaces for compute pods (a custom seccomp profile or a runtime with user namespaces), or a Landlock engine is added as the fallback. Landlock is unprivileged and works inside containers on recent kernels (filesystem rules from 5.13, TCP port rules from 6.7), but it has no hostname-level network rules and cannot hide a path by mount. This is from memory and untested: bubblewrap is not installed in this environment.
- **Container-isolated profiles.** A profile may declare `isolation: container`, meaning the container is the boundary. Then per-command network approval is replaced by the profile's network policy (egress proxy or `NetworkPolicy`), and the UI says network access is set by the administrator.
- **`doctor`** reports which engine is active, and fails closed: with the sandbox on and no engine available, commands are refused unless the profile is container-isolated.

## Git credentials

Today git runs with prompts off (`GIT_TERMINAL_PROMPT=0`) and no credential mechanism, so private clones and pushes work only where the host already has git credentials. On a Hub the compute container has none, and must not hold any at rest. The `code-review` feature already has most of what is needed: GitHub device-flow sign-in, GitLab PKCE sign-in with dynamic client registration for self-hosted servers, token sign-in, refresh, and a per-user secret store. The design promotes that to one core service that both git and `code-review` use.

**Credentials a user sets up in the Control Plane** (Settings, Git credentials; stored per user and encrypted, like other secrets):

| Kind                                   | How the user adds it                     | What git receives                       |
| -------------------------------------- | ---------------------------------------- | --------------------------------------- |
| GitHub                                 | Device-flow sign-in, or a token          | Username `x-access-token` and the token |
| GitLab (a server URL for self-managed) | PKCE sign-in, or a token                 | Username `oauth2` and the token         |
| Username and password                  | Pasted host, username, password or token | Those values                            |

A record has an id, a label, a kind, hosts, an optional path prefix (for example `acme/*`, so a personal token is not offered for other organizations' repositories), and refresh data. A user may add several. A project binds one, or leaves it on `auto`, which matches by host and then by longest path prefix.

**On a Hub, sign-in changes.** GitHub's device flow works as is. GitLab's PKCE flow uses a loopback redirect (`127.0.0.1:43821`), which cannot reach a browser talking to a remote Hub, so the Hub needs its own callback route on the public URL, as MCP OAuth does.

**Primary design: an injecting egress proxy.** This follows how this kind of cloud session works (its documentation describes "network secrets": a key saved per host, the proxy adding it to requests to that host, and a dummy value in the sandbox's environment, such as `GH_TOKEN=proxy-injected`). Compute's git traffic to named hosts goes through a proxy in the Control Plane that adds the credential. The token never enters compute, so a command, a malicious script or a prompt-injected model cannot read it. That removes the main residual risk below.

- **Path.** The compute image sets `https_proxy` to the Control Plane's egress endpoint, reached over the executor channel (compute has no inbound path and needs no direct route to the Hub), and trusts a CA the Hub issues per deployment (`GIT_SSL_CAINFO`, `NODE_EXTRA_CA_CERTS`). The environment carries dummy values (`GH_TOKEN=proxy-injected`) so tools start.
- **Rule per request.** The proxy identifies the runtime and its running `execId`, applies the same checks as the helper (run in flight, policy, matching credential, per-chat approval, rate limit), and adds the `Authorization` header for allowed hosts and paths only. Other hosts pass through without credentials, or are refused by network policy.
- **Scope.** Works for HTTPS git and API calls (`gh`, `glab`, package registries). It does not cover SSH (rewritten to https), clients that pin certificates, or hosts the admin did not list.
- **Cost.** TLS interception means operating a CA and hardening the proxy: 1 to 2 weeks on top of the credential service.
- **What it does not prevent.** During a run a command can still make authenticated requests (it can push). It cannot read or keep the token, or use it after the run, and every use is audited.

**The helper (fallback).** For clients the proxy cannot serve (pinned certificates, a tool that insists on a token in its own config), the compute image ships `pengy-git-credential` and its system git config sets `credential.helper` to it and `credential.useHttpPath` to `true`. SSH remotes are rewritten to https with `url.<base>.insteadOf`. When git asks for a credential, the helper talks to the runtime over a local socket. The runtime sends `credential.get {host, protocol, path, execId}` up the channel. This is the one request type compute may initiate, apart from `hello` and heartbeat.

**What control checks before answering:**

1. The runtime credential identifies a user, and `execId` (set by the runtime in `PENGY_EXEC_ID` for each command or job) belongs to a run in flight for that user. A process with no `execId`, or one whose run ended, gets nothing.
2. Admin policy allows user git credentials and the host (`allowUserGitCredentials`, `allowedGitHosts`).
3. A credential matches the host and path, or the project's binding.
4. The user has approved it for this chat, like a network approval: the first use pauses the command and asks ("Let this chat use your GitHub credential for github.com/acme/*?"), with the choices this chat, this project, or deny. A run with no user present (a scheduled or worker run) uses only a project-level approval, otherwise the request is denied. No answer in two minutes is a denial.
5. A rate limit per runtime.

It then returns the username and secret for that one call. Tokens are refreshed in control. Nothing is written to the workspace: the helper's `store` is a no-op, no token goes into a remote URL, and an `erase` from git (the server rejected the credential) marks the record as needing sign-in again.

**What "short-lived" means here (helper fallback only; with the proxy the token never leaves control).** The Hub never stores a token in compute and releases one only per use, to an approved chat. How long the token itself lives depends on what the user connected. A GitHub App user token (8 hours) or installation token (1 hour, limited to chosen repositories) expires quickly. A classic OAuth app token, a personal access token or a password does not, and the Hub can only release it per use. The settings page says which kind each credential is, and an admin can require GitHub App credentials.

**Residual risks, stated plainly.** With the proxy, a command can still make authenticated requests during a run but cannot read or keep the token. With the helper fallback, while a run is active, any command in the workspace can run the helper and get a token, including a malicious script in a cloned repository or an instruction the model followed. The mitigations are the per-chat approval, narrow path prefixes, short token lifetimes where the provider allows, the rate limit, output redaction of issued tokens (an extension of `scrubbedEnv`), and an audit record (user, host, path, chat, run, time, outcome, never the secret).

**Admin policy flags** (3.5): `allowUserGitCredentials`, `allowedGitHosts`, `requireGitApproval` (default on), `requireGitHubApp`.

## On-demand compute

A chat needs a computer only for shell, files, search, jobs, git, checks, the browser and stdio MCP. A web search, a research task, or work on documents needs none, so compute is not started until something asks for it.

**Design (yours, with refinements marked).**

- **`provision_compute` tool.** Creates the workspace and starts its runtime. It blocks until the runtime is ready, sending progress events ("Starting your workspace") that the UI shows, and returns a plain result: ready, or a typed failure the model can act on (no capacity, over quota, not permitted). It is idempotent per user and workspace, so two chats on one project, or the model calling it twice, get one runtime. It takes an optional `profile`, listing only the profiles the user may pick (`allowedFor`).
- **Without compute, the workspace tools fail with a clear message.** For example: "No computer is attached to this project. Call provision_compute, then try again." The tool list stays the same whether or not compute is attached. This keeps the model's tool definitions stable, which is better for provider prompt caching than adding and removing tools between runs. (Refinement: the run's per-run context also states "compute: not attached", so the model usually calls `provision_compute` first and the failure is only the fallback.)
- **Attaching is different from waking.** _Attached_ means the project has a runtime record. A sleeping runtime stays attached, and waking it needs no tool: the first workspace call wakes it, on empty scratch space unless the administrator's storage holds the files. `provision_compute` is for the never-provisioned case, so only that case pays for an image pull.
- **The failure is typed** (`no_compute`) so the loop guard does not count it as a repeated tool failure.
- **Chats attach automatically when the policy is `always` (settled).** A chat's first workspace call (a command, a file, a search) attaches compute without a model round trip, in a Code chat or any other; a chat that never touches the workspace starts nothing. Under `ask` the call fails and names the tool. A gate in front of the workspace tools (the same middleware seam as `onlyTools` and `withoutTools`) provisions first, then runs the call. The transcript shows the same `provision_compute` card whether the model or the harness started it: same events, wording, progress and approval (if the policy is `ask`). The user cannot tell which. The event records who started it (`model` or `harness`) for audit and debugging, and the UI does not show it. The model learns of it from the first workspace result, which begins with a line saying a workspace was started, and from the run context saying compute is attached. Several workspace calls in one model turn share one provisioning, because it is idempotent.
- **Policy.** `agentMayProvision` is `always`, `ask` or `never`. With `ask`, the user approves in the normal approval flow, showing the profile and size. Per-user limits on concurrent runtimes apply in every case.
- **Chats with no project** get a scratch workspace tied to the chat, with the same retention rules as other sleeping workspaces.
- **Features that need compute** (`browser`, stdio MCP, `worker`, `huddle` git work) go through the same gate.
- **What still works with no compute:** web, artifacts, chats, plans, settings, remote MCP, and reading attachments (they are blobs, read by the loop).

## What the plan says that changes

- **3.3, run token.** The plan has a run token that authorizes the LLM proxy, the MCP gateway and the artifact API from compute. In this design compute calls none of them, and the credential it holds authorizes only the executor channel. Rename it the runtime credential. The LLM proxy and MCP gateway belong to the separate-loop increment, not to the first release.
- **3.3, client implementations** (artifacts, transcripts, usage, checkpoints over the transport) are needed only when `loop` is a separate process.
- **3.4.** `spawn` still carries an opaque credential in `env`; its meaning changes as above. The reliability bullets (heartbeat, lease, resume) are implemented here in 3.3 for the loop side and in 3.4 for the provisioner side.
- **The first spike** keeps its survey table and risks, and is marked as superseded for the cut line.

## Estimate and order

Rough, for one engineer who knows the code. The first spike's estimate was a guess in the same way; these are no better.

| Step                                                                                                                                                                | Engineer-weeks | Main uncertainty                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------- |
| 1. Executor seam: `Workspace` interface and op table, in-process implementation, tests across the four families, convert direct `node:fs` uses, prompt-context call | 3 to 4         | The 17 files; behaviour of path guards when moved                                                  |
| 2. Remote executor and `compute` role: channel, streaming exec, files, search, jobs, dial-out, runtime credential                                                   | 3 to 4         | Streaming and binary over the transport; browser feature; screencast frame volume over the channel |
| 3. Leases, fencing, heartbeat, interrupted-turn resume                                                                                                              | 2 to 3         | Fencing every write path                                                                           |
| 4. Roles, presets, `--join`, `doctor`, health, image split, per-preset compose and CI smoke tests                                                                   | 2 to 3         | CI that runs Docker and kind                                                                       |
| **First release**                                                                                                                                                   | **10 to 14**   |                                                                                                    |
| 5. Linux sandbox engine (bubblewrap, `doctor` check, container behaviour; Landlock fallback if needed)                                                              | 2 to 3         | Namespaces inside containers; cannot be tested here                                                |
| 6. Git credentials (core service, injecting proxy and CA, fallback helper, per-chat approvals, Hub sign-in routes, settings page, audit)                            | 3 to 5         | Hub-side GitLab sign-in; approval flow for unattended runs                                         |
| 7. On-demand compute (`provision_compute`, gating, attach and wake states, scratch workspaces)                                                                      | 1 to 2         | Interaction with sleep and the provisioner states in 3.4                                           |
| **First release with steps 5 to 7**                                                                                                                                 | **16 to 24**   |                                                                                                    |
| Later: shared state (Postgres stores, event bus, replay `seq`, sticky routing)                                                                                      | 3 to 4         | `LISTEN` behind poolers                                                                            |
| Later: separate `loop` role (LLM proxy, MCP gateway, Control Plane clients, versioned protocols)                                                                    | 6 to 9         | Checkpoint volume, streaming fidelity                                                              |

Each step leaves the single-user server working. Step 1 is also useful on its own, because it makes the single-user server testable against a fake executor.

## Decisions

Decisions 1 to 12 were settled on 2026-12-27. Decisions 13 to 17 were added the same day after a second stress test. "You chose" marks an answer you gave; "Code" marks one the code decided; "Default" marks a recommendation nobody contested.

| #   | Decision               | Outcome                                                                                                                                                                                                                                                                                         | Basis                        |
| --- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 1   | Seam                   | A workspace executor with four families (exec, files, search, jobs). Tool logic stays in the loop.                                                                                                                                                                                              | Design discussion            |
| 2   | First-release topology | `control` and `loop` in one process, `compute` separate. A separate loop is a later increment.                                                                                                                                                                                                  | Design discussion            |
| 3   | Path guards            | Run on the compute side, where links resolve on the real filesystem.                                                                                                                                                                                                                            | Default                      |
| 4   | Skill scripts          | Copy per run, incrementally. The loop works out the enabled skill files and their hashes, as `SkillMirror` does for a local folder, and pushes changed files to a mirror root on compute, outside the workspace and read-only to the sandbox. The shell keeps using `$PENGY_SKILLS`.            | Code (`skill-mirror.ts`)     |
| 5   | Jobs and sleep         | A runtime stays awake while a job or command runs. An admin sets a maximum awake time (proposed default 4 hours); past it the job is stopped and the user sees a notice.                                                                                                                        | You chose                    |
| 6   | Features with `runs`   | Keep `worker` and `huddle`. They share the user's runtime and workspace. Convert `worker/server/store.ts`, the one file that uses the filesystem directly.                                                                                                                                      | You chose; Code              |
| 7   | Images                 | One image for `solo` and `team`. A separate compute image for `docker` and `kubernetes`.                                                                                                                                                                                                        | Default                      |
| 8   | Executor transport     | A dedicated channel. `RemoteTransport` is client-initiated HTTP RPC, with a WebSocket only for pushed events, binary replies returned whole, and no server-initiated requests or streaming, so it cannot carry this. Reuse its auth headers and backoff (1 second doubling to a 15 second cap). | Code (`remote/transport.ts`) |
| 9   | Runtime affinity       | Forward a run start to the replica holding the runtime's socket, and relay frames as the fallback BYOK runs need. Built with shared state, not in the first release.                                                                                                                            | Default                      |
| 10  | Inbound paths          | None. No `net` family and no inbound listeners. Compute pushes events, including screencast frames. Reopen if a user-facing port preview is wanted.                                                                                                                                             | You asked; Code              |
| 11  | Feature entry points   | A per-role entry in the feature host. Compute-side handlers are reached through `workspace.invoke`.                                                                                                                                                                                             | Default                      |
| 12  | Docker socket          | The Compose example puts a socket proxy in front of the socket (create, start, stop, list, remove only). The plain mount is documented as unsafe.                                                                                                                                               | You chose                    |
| 13  | Linux sandbox          | Support it: a bubblewrap engine behind `SandboxProvider`, with Landlock as the fallback where containers block namespaces. See Linux sandbox.                                                                                                                                                   | You chose                    |
| 14  | `local` profile trust  | One user or a trusted group only. More than one user needs `acknowledgeSharedTrust: true`; untrusted users need a container provisioner.                                                                                                                                                        | You confirmed                |
| 15  | Git credentials        | A core service: credentials set up in the Control Plane (GitHub, GitLab, username and password), injected by an egress proxy so the token never enters compute, with a credential helper as the fallback; per-chat approval either way. See Git credentials.                                    | You asked for the design     |
| 16  | On-demand compute      | A `provision_compute` tool; workspace tools fail with a clear message when none is attached. A Code project attaches automatically on its first workspace call, shown in the transcript exactly like a model call.                                                                              | You chose                    |
| 17  | Kill-mid-edit test     | Required: kill compute during a multi-file edit and check the resume. See Tests that matter.                                                                                                                                                                                                    | You chose                    |

## Not read, not verified

- The main files of the contributed features beyond their manifests, in particular `office` and `html`. `browser/server` was sampled: it has an Electron implementation and a headless one over CDP behind one interface (`contract.ts`).
- `thread-hooks`, the subagent and `task` tool internals, git tools, and `contrib-host` beyond `core-stores` and `runs` capabilities.
- Whether `RemoteTransport` can carry streamed and binary frames in both directions.
- How `JobManager.listeningPorts` is used. It appears in the browser feature's `guard`, `manager` and `access` files and in `boot/local-access.ts`; only the file names were read.
- Postgres `LISTEN` and `NOTIFY` and advisory-lock behaviour in the intended deployments. No Postgres was available here.
- The count of direct-filesystem sites is a grep of imports and common calls, not a call graph; the real number may differ.
- All estimates.

## Step 2 as built (first part)

The executor channel and a `compute` entry point exist, in `packages/core/src/workspace/remote/`:

- `frames.ts`, `link.ts`: the frames (`hello`/`welcome`/`refused`, `request`/`response`, `resume`/`unknown`, `cancel`, `ping`) and an in-process link used by tests. `API_VERSION` is checked on `hello`; a mismatch is refused with a plain-words reason.
- `client.ts` (`RemoteRuntime`): control's side. Its `workspace` is generated from the operation table, so a new operation needs no code. Reads are sent again after a reconnect; writes, commands and jobs are asked about by id (`resume`) and, past the grace window or when compute has no memory of them, fail with `InterruptedError` rather than run twice. An `AbortSignal` on `exec.execute` becomes a `cancel` frame.
- `server.ts` (`ComputeRuntime`): compute's side. It runs requests against a local workspace, keeps outcomes for the grace window, and answers the same id from memory.
- `socket.ts`, `compute-main.ts`, `apps/cli/src/compute.ts`: compute dials out over a WebSocket (`/api/compute`, bearer runtime credential, ping, backoff, `HTTPS_PROXY`); `mempengy compute --hub <url>` with the credential in `PENGY_COMPUTE_CREDENTIAL`.
- `registry.ts`, `routed.ts`: `RuntimeRegistry` issues credentials bound to one owner (hash kept, in memory), authenticates the door, and `routeWorkspace` serves each call from the owner's runtime. An owner who has a runtime is never moved onto the server's machine when it drops.

Tests run the whole workspace suite and the file-tool suite against the local workspace and against a remote one, plus protocol cases (reconnect inside and past the grace window, compute restart, cancel, version refusal, binary content, unknown operations) and a real WebSocket test.

Added after the first part:

- The chat id travels on every request (`chatId` on the frame). Compute runs the request inside that chat (`runInChat`), so the record of what a chat has read is kept per chat on the machine that holds the files. A test shows chat B is not told its edit is stale because chat A read the file.
- File writes and edits now go through a copy beside the file that is swapped in with a rename (`GuardedFilesystemBackend.replacing`). The kill-mid-edit test starts compute as its own process and kills it with SIGKILL in the middle of an 8 MB write; before this change the file was left empty, after it the file is always the old or the new text. A copy left by a killed process is swept by the next write to that file once it is a minute old.
- Runtimes are saved in the app database (`compute_runtimes`, owner-scoped, row-level security applies), as a hash of the secret only. A credential binds to the owner and optionally one workspace; `RuntimeRegistry.runtimeFor(owner, workspace)` picks a runtime for the workspace first, then one for all of the owner's workspaces, and falls back to the server's machine only when none match. Channels `compute:join`, `compute:list`, `compute:remove` (acting for the signed-in user only) and a "Your computers" section in Settings > Advanced on the web surface show the command to run on the new computer.
- Jobs on compute are reported to the server (`event` frames and a snapshot at each connection). The server's `JobManager` keeps a copy (`adopt`/`settle`), so the Jobs panel, the notices, "this job finished" notes and waking an idle chat work for remote jobs, and stopping, reading and clearing go to compute. A job that ends while the connection is down is found out about on reconnect; jobs a restarted compute no longer has end as failed.

Known limits, on purpose: `exec.execute` returns its output whole (the local one does too; streaming is what jobs are for); ports a remote job listens on are not forwarded to the user's browser; `jobs:output` and `jobs:kill` by job id do not check who owns the job (true of local jobs as well); leases, fencing and `epoch` checks are step 3.

## Step 3 as built

What now exists, and where the design above was narrowed.

**Leases.** Table `run_leases(thread_id, owner_id, holder_id, epoch, expires_at)` in its own domain (`domains/leases`). `RunLeases` (`run-leases.ts`) takes a chat's lease with a compare-and-set on the epoch, so two servers racing for one chat cannot both win; a taking raises the epoch. `hold()` renews on a timer (a third of the lease time, 30 s by default) and calls `onLost` when a renewal shows another holder, or when the database cannot be reached for as long as the lease lasts. A lease that was let go keeps its row and epoch, so the next taking is always higher. The server's name (`holder_id`) is kept in `config/node-id`, so a restarted server takes back what its earlier self held at once.

**What carries the epoch.** `AgentService.run` takes the lease before a run starts and wraps the whole run in `runWithLease` (an `AsyncLocalStorage`, `currentLease()`). A chat held by another server refuses the run with a plain message and no `run_start`. Losing the lease aborts the run, and it ends as `run_end reason:'stopped' cause:'lost'`.

**Fencing, by store.**

- Checkpoints (`put`, `putWrites`) and transcript rows (`insert`, so events, user messages and flushed text) are written through `fenced()`: one transaction that first updates the lease row `WHERE epoch = mine`. Zero rows means someone took the chat, and the write is refused with `LeaseLostError`. The same statement locks the row, so a takeover waits for a write that has begun, on every engine (SQLite, Postgres, MySQL).
- Artifact writes (`create`, `write`, `createFile`, `writeOffice`) check with `assertHeld` before they start. This is weaker: an artifact write is several statements, and a takeover between the check and the last statement is not caught. Left on purpose; making the whole artifact write one transaction is a change to that store, not to the fence.
- `SessionStore` drops a refused write quietly, since what it was saving is the new holder's to say.
- A write outside a run (a person's own action) has no lease and is never fenced.

**Compute.** The request frame carries `epoch` (from the run's lease), `chatId`, and optionally `deadline`. `ComputeRuntime` remembers the highest epoch per chat (the last 10 000 chats), refuses a lower one with code `stale_epoch`, and when a higher one arrives it stops what the older run still has going for that chat. A request past its deadline is refused (`deadline_exceeded`), and one that is running is aborted when its deadline comes. `RemoteRuntime` takes `requestDeadlineMs`; unset means no limit, because a command has its own timeout.

**Liveness.** `keepAlive()` (socket.ts) pings every 25 s and terminates a connection that has said nothing for 70 s. Both ends use it, so a connection that died without a close is found by each side on its own and the reconnect and grace rules take over.

**Cut-off runs.** `run_end` got an optional `cause: 'lost'`; `reason: 'interrupted'` still means "paused for approval". Three things produce it: a lost lease, startup recovery (`SessionStore.recover` takes the lease of each orphaned run, so the old server cannot write after it, and skips a chat another server still holds), and a computer that does not come back inside the grace window (`RemoteRuntime.onGaveUp` → `RuntimeRegistry.onGaveUp` → `AgentService.stopLost`). The state carries `isLost`. The transcript shows "Pengy was cut off" with **Resume where Pengy left off**, which calls `agent:resumeLost`: a turn with no user message that tells the model its last step may not have finished and that it must read files again before editing.

**Tests that cover it.** `run-leases.test.ts` (acquire, refuse, expiry, takeover, restart, renewal, fence), `run-failover.test.ts` (stale epoch and takeover on compute, deadline, giving up, silent connection, stale loop's transcript write refused, recovery with a live and an expired lease, a run losing its lease mid-way), `wake.test.ts` (resume once, only after a cut-off), `workspace-kill.test.ts` (compute lost mid-edit through the tool).

**Left on purpose.**

- Not tried against a real second server or a real database over a network; the two-server cases are two `RunLeases` objects on one database.
- Lease renewal rides on the database the run already uses; a database outage longer than the lease time ends every run on that server.
- A stopped run is not resumed automatically: the user presses the button.
- `exec.execute` still returns whole output; a command killed by a takeover reports as aborted.

## Step 4 as built

**Roles and presets.** `apps/server/src/roles.ts`. `--roles` / `PENGY_ROLES` takes `all`, `control`, `compute` (`loop` alone is refused until a separate loop exists, and `control` brings the loop with it); `compute` runs nothing else. `--preset` / `PENGY_PRESET` (`solo`, `team`, `docker`, `kubernetes`) fills in defaults only: `docker` and `kubernetes` default to control+loop with **no local compute**. With no local compute `routeWorkspace` does not fall back to the server's machine: a user with no joined computer gets "No compute is connected to this workspace yet" instead of the server's shell. The entry loads the control role (`control.ts`) with a dynamic import, so a compute process loads none of the stores, sign-in or loop; `tests/role-boundary.test.ts` fails if a static import of the compute entry reaches them.

**Trust rule.** A server with a Hub config and local compute refuses to start without `--acknowledge-shared-trust`, and says to use the `docker` preset otherwise.

**Join tokens.** `compute:join` now issues a token (`pgj_…`, 15 minutes, single use, only a hash kept in `compute_join_tokens`) instead of the long-lived credential. `POST /api/compute/join` trades it for the runtime's credential (the delete of the token row decides which of two racing redeemers wins; wrong or used or late tokens all answer 401; ten failures a minute from one address answer 429). The computer saves the credential in its data folder (mode 600) and later starts need no token. The UI command now carries `PENGY_JOIN_TOKEN`. `--roles compute --join <url>` and `mempengy compute --hub <url>` share `startComputeRole`.

**Proxy.** The old code gave every connection an `HttpsProxyAgent` when `HTTPS_PROXY` was set, so a server on the same machine or network was reached through the proxy; this surfaced in the process smoke test (a 403 from the proxy). `proxyAgentFor` now uses the proxy for `https` addresses only and skips hosts named in `NO_PROXY`. `https-proxy-agent` is now a declared dependency of the server and the CLI (it was only there by accident).

**Doctor and health.** `doctor.ts`: database answers (opened without migrating; for Postgres, warns when the role skips row security), blob store takes a probe object, data folder writable, `--public-url` agrees with the Hub config, the trust rule, git present for local compute; for a compute process, the server's `/readyz`, a join code or saved key, and the data folder. Failures stop startup, warnings are printed. `/healthz` and `/readyz` on the server.

**Images and examples.** (Superseded: there is now one image for every role, and the role is chosen at start.) `apps/server/Dockerfile` gained `control` (no browser or build tools) and `compute` (git, Chromium, compiler, Python) targets; the default target is unchanged. `deploy/team/compose.yaml`, `deploy/docker/compose.yaml` (hub, Postgres, an opt-in compute container), `deploy/kubernetes/mempengy` (hub Deployment, volume, Service, probes, optional hand-started compute StatefulSet), and `deploy/smoke.sh`.

**CI.** The `linux` job's `npm test` now includes `tests/smoke/server-roles.test.ts`: real processes, a `docker`-preset server, a computer joining by token, the folder listing served by the computer, the computer SIGKILLed and noticed, and the same computer coming back with no token. A new `containers` job runs `helm lint`, `docker compose config` and `deploy/smoke.sh`.

**Provisioners (3.4).** `compute.provisioner` (or `PENGY_PROVISIONER`) can now be `docker` or `kubernetes` beside `process`. Each computer is one container or pod of `compute.image`, which gets `PENGY_ROLES=compute`, the server's address (`compute.hubUrl`, the name a computer reaches it by, never the public sign-in address) and a single-use join token in its environment. The Docker one talks to the engine's API over its socket, or an http address for a socket proxy (`compute.dockerUrl`), on `compute.network`, with `AutoRemove`. The Kubernetes one uses the server's own service account (token and certificate read from the pod) to create pods in `compute.namespace` (default: the server's own), with `restartPolicy: Never`, no service account token in the pod, dropped capabilities, `nodeSelector` and `imagePullSecrets`. `compute.profiles` names kinds of computer with `memoryMb` and `cpus`, which become limits. Names and labels carry a digest of the owner, never the owner's id. The chart's `provisioner.enabled` adds the Role that allows create, get, list and delete on pods in the release's namespace and nothing else. Shutting the server down stops or deletes what it started. Tested against a fake engine on a unix socket and a fake API server (the requests sent, a refused start cleaned up, a refusal's message passed on); config parsing and refusals are tested too.

**Provisioners: not done.** No Docker daemon or cluster was here, so neither provisioner has started a real container or pod, and the Role in the chart was not applied. A container or pod left behind by a server that crashed is not found and removed (the labels `mempengy.compute` and `app.kubernetes.io/name=mempengy-compute` let an administrator do it). A computer's credential still lives in the container and goes with it. A started computer's files are scratch space (see "Projects on the computer"). The join token is in the container's environment, so `docker inspect` or `kubectl get pod -o yaml` shows it: it works once and expires with the start request.

**Not verified here, on purpose.** There was no Docker daemon, Helm or Kubernetes in this environment, so the images were never built, `deploy/smoke.sh` was never run, the chart was never linted or installed, and the compose files were only parsed (`docker compose config`). The `containers` job is the first real run of all of that and may need fixes. Also not done:

- A chat that uses the shell through a model in the smoke test: the test checks that the folder listing is served by the computer, not a model-driven run. The cut-off and resume path is covered by the step 3 tests.
- Rolling-upgrade protocol skew (one version of tolerance) and a separate `migrate` command.
- Cloud projects: done, see "Projects on the computer". Not done there: a linked folder is checked on the computer only when its server is the one holding the connection (another server trusts it), and a linked folder that is deleted later is made again, empty, by the computer when a command first runs in it.
- `/healthz` for a compute process (it has no HTTP server); a supervisor watches its exit code.
- Replicas: the chart keeps one, because shared state (the event bus, replay sequence, sticky routing) is a later step.

## Step 5 as built

**Engine.** `sandbox/bubblewrap.ts`, `BubblewrapProvider` (id `bubblewrap`, Linux), behind the same `SandboxProvider` and `SandboxManager` as Seatbelt; the automatic engine picks it on Linux. `buildBubblewrapPlan` turns a `SandboxPolicy` into arguments, and the order is the rule (a later mount wins): the whole filesystem read-only; private `/dev` and `/proc`; the workspace, added folders, tool caches and the command's own temp folder (its `TMPDIR`, removed when it ends) writable, `/tmp` itself read-only as on macOS; every `.git` (a folder, a worktree's file, a submodule's, to four levels, not inside `node_modules`) read-only again; credential paths hidden (a folder by an empty read-only tmpfs, a file by `/dev/null`); then a new network namespace unless the policy gives network. New PID, IPC and UTS namespaces and `--die-with-parent`; the command stays in its caller's process group (no `--new-session`; it has no terminal anyway), so stopping the group, as jobs and time limits do, ends everything the sandbox started, and the end of the sandbox's PID namespace ends the rest: a command that outlives its time takes everything it started with it (tested).

**Availability is a real run.** `isAvailable()` starts the smallest sandbox that uses everything a command does (user, PID and network namespaces, `/proc`, `/dev`) once and remembers the answer, so a host that restricts user namespaces (Ubuntu 23.10 and later without an AppArmor profile for `bwrap`, default Docker and Kubernetes profiles) reports "installed but cannot start a sandbox here (reason)" instead of failing each command. With the sandbox on and no engine, commands are refused as before; `SandboxManager.unavailableReason()` carries the reason.

**Package registries with the network off.** A network-off sandbox cannot reach the registry proxy on the host's loopback. The proxy now also listens on a unix socket (in a folder only this user can enter), and the sandbox starts the command behind a small relay that listens on the proxy's port on the sandbox's own loopback and passes each connection to that socket; it exits with the command's status. The proxy still decides which hosts and ports. Tested with a real proxy and a real sandbox: an allowed target connects, any other host is refused, a direct connection fails, and the exit status passes through.

**Container isolation.** `ContainerIsolatedProvider` (id `container`) is for a computer that is itself a container or VM where bubblewrap cannot start. It is on only when the administrator sets `PENGY_ISOLATION=container`, never by guessing. Commands run as they are and the container is the boundary; the network is whatever the container's network policy allows, so the per-command network switch does nothing there and the engine says so in its label ("Container (network set by your administrator)"). The `compute` image sets it, and installs bubblewrap; bubblewrap is still used first wherever it works.

**`doctor`.** A `sandbox` line on any machine that runs commands (control with local compute, and compute): the engine in use, or a warning with the reason and what to do (install `bwrap`, or set `PENGY_ISOLATION=container`). A warning, not a failure, because a person can turn the sandbox off in Settings. The compute role also hides its own key to the server (`credential` in its data folder) from commands; `~/.local/share/keyrings` joins the default hidden paths.

**Tested for real.** bubblewrap 0.9.0 was installed here and `tests/main/sandbox-bubblewrap.test.ts` runs real commands: writes only in the workspace and the command's temp folder; a write elsewhere fails with the filesystem hint; git data, a hook and a submodule's git data cannot be changed; credential files and folders cannot be read; the network is off unless allowed; the registry relay; timeouts; the manager's automatic choice. Those tests skip with the reason where bubblewrap cannot start.

**Differences from Seatbelt, and what is not done.**

- A command that may "listen" with the network off can accept connections only from inside its own sandbox: the host's browser cannot reach a dev server it starts, because a separate network namespace cannot be partly shared. To serve to the host the command needs network access. The `listen` hint says to ask for it; it is not specific to Linux yet.
- A `.git` that a command creates after it starts (a fresh clone) is writable until the next command; the macOS profile covers any path by pattern, bubblewrap can only cover what exists.
- No Landlock fallback. Inside containers that block namespaces the choice is the administrator allowing them or `PENGY_ISOLATION=container`.
- Windows has no engine (unchanged).
- Not run here: bubblewrap inside Docker or Kubernetes with their default profiles, and the compute image's behaviour there. That is part of the `containers` CI job's first run.
- `PENGY_ISOLATION=container` is not shown in Settings beyond the engine label; a per-profile `isolation` field arrives with profiles.

## Step 6 as built

**What a person gets.** Settings, Advanced, "Git credentials": add a GitHub token, a GitLab token, or a username and password for any host, optionally for one path prefix (`acme`), list them, remove them, choose per credential whether chats must ask first, and see what used them lately. The secret is encrypted at rest (the server's `Cipher`; with no key set the form says why it cannot save) and no channel, list, log or audit row ever returns it. A chat asks to use one with the `credential_access` tool; the model never sees the token, and nothing in a command's environment, git config or file holds it.

**How a request gets its credential.** One proxy per computer (the registry proxy, extended). A command on a computer with git credentials routed gets `HTTPS_PROXY` with a token that names its chat (`ExecGrants`, released when the command ends), a CA bundle (Node's roots plus the server's egress CA, in `GIT_SSL_CAINFO`, `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`) and dummy `GH_TOKEN` and `GITLAB_TOKEN` of `proxy-injected`. When it sends a CONNECT, the proxy asks the server (`tunnel-open` over the executor channel) whether it serves that host for that chat's owner. If yes, the connection is carried over the channel as base64 frames (`tunnel-data`, `tunnel-end`), the server ends TLS with a leaf certificate for the host from its own CA (`@peculiar/x509`, ECDSA P-256, 7-day leaves, the CA in the server's private folder), reads the HTTP requests, and for each one picks the credential (longest path prefix), applies the checks below, replaces any `Authorization` the command sent with `Basic` (git paths) or `Bearer` (`/api/` and `/graphql`, token kinds), and forwards it to the real host. If the server does not serve the host, the proxy behaves as it always did (network if the command has it, package registries if allowed, else 403). On a machine that is the control (solo, team) there is no channel: `GitServices.localPort` is the same thing in process (covered by unit tests of the pieces, not by a run with a real command).

**Checks, per request.** The runtime belongs to the chat's owner; a run of that chat is in flight; the owner has a credential that matches host and path and the host is in the administrator's list (when there is one); this chat was allowed to use the credential (see below); at most 1200 requests a minute per person (429 after). A 401 from the host marks the credential "needs a new token" and it is no longer sent. A refusal is an HTTP answer with words for the model ("use the `credential_access` tool"), not a dropped connection.

**Approval.** Not the spec's pause-and-ask with a timeout: `credential_access` is a tool with a policy effect (`git-access`) that asks in every permission mode, and plan mode refuses. The card is the usual tool-approval card; its answer is "this chat". It asks only until the chat is allowed for that credential, or the credential is set to not ask, or the administrator turned approval off; a host with no credential asks nothing (the tool says there is none). The chat's allowance lives in memory and is dropped with the chat or the credential. The tool is named `credential_access`, not `git_*`, because the git feature owns that prefix and the core must not name it.

**Audit.** `repo_credential_uses` (domain compute): owner, credential, chat, host, method, path (no query), outcome (`sent`, `anonymous`, `needs-approval`, `rate-limited`, `rejected`, `failed`), status, time. Pruned to 30 days. Not exported with a person's data. Recent rows are shown in the settings page. Never the secret or query strings.

**Administrator.** Hub config `git: { allowUserCredentials, allowedHosts, requireApproval }`, defaults `true`, `[]`, `true`. Turning off hides adding and stops use; the host list limits both adding and sending. `git.pushBranchPrefix` (for example `pengy/`, default unset) limits pushes: the server reads the commands at the start of a push request and answers 403, before the credential is used, unless every ref it changes is a branch under the prefix (a tag, a deletion of another branch, or a compressed body that cannot be read is refused too). Reads are not touched.

**Tested for real.** `git-egress.test.ts`: the injection with a fake HTTPS host, the client's own `Authorization` dropped, Bearer for API paths, the audit has no secret, prefix and auto-approve, 401 handling, refusal reasons, rate limit. `git-egress-flow.test.ts`: a real `git` and `curl` in a real command on a real compute runtime joined over the channel, a real `git http-backend` behind HTTPS that wants the token: refused before approval and the host hears nothing; clone and push after; the token is nowhere in the command's environment, `.gitconfig` or `.git/config` or the audit; another chat is refused; and the same through bubblewrap with the network off. `git-credentials.test.ts` and `git-services.test.ts`: storage, encryption, owner isolation, longest prefix, the tool and the question.

**Not done, said plainly.**

- No GitHub device-flow or GitLab PKCE sign-in, and no Hub callback route: a person pastes a token. The `kind` field and `needsSignIn` are where they plug in.
- No `pengy-git-credential` helper for clients that ignore `HTTPS_PROXY`, and no SSH. A client that ignores the proxy sends no credential and fails; it is not given the secret.
- No `requireGitHubApp` flag.
- Approval is per chat, not per project; there is no timeout because nothing waits.
- One host per credential record. The tunnel has no backpressure (a very large clone is held in memory in the channel's queue) and no per-chat limit, only per person.
- A chat's allowance is not kept across a server restart (it asks again).
- A request over HTTP/2 or a client that pins its own certificates is not served; ALPN offers HTTP/1.1 only.
- Not run here: macOS Seatbelt through the proxy, Docker, Kubernetes, real GitHub or GitLab (including a push through GitHub's own protections).
- The settings page is not exercised by a browser test.

## Step 7 as built

**What exists.** `provision_compute` (a core tool with a policy effect, `provision`), `ComputeProvisioning` (the idempotent service), a `ComputeProvisioner` interface with one implementation, `ProcessProvisioner`, and a gate in `routeWorkspace` for Code chats. Everything is off until the administrator sets a provisioner: Hub config `compute: { provisioner: none | process, agentMayProvision: always | ask | never, maxRuntimesPerUser, readyTimeoutSec }`, or `PENGY_PROVISIONER`, `PENGY_AGENT_MAY_PROVISION`, `PENGY_MAX_RUNTIMES_PER_USER` without a Hub. Defaults: `none`, `ask`, 3, 60 s.

**The service.** `provision({ownerId, workspaceId, profile?, startedBy})` returns `ready` (with `wasStarted`) or a typed failure: `not_configured`, `not_permitted`, `over_quota`, `unknown_profile`, `offline` (a computer is attached but not connected: it is not replaced by a second one), `timeout`, `failed`. It is idempotent per person and workspace: a connected computer is returned, a start under way is shared, so two chats, two calls in one turn, or the model and the harness at once start one. It issues a one-use join token (environment, never the command line), asks the provisioner to start a computer that joins with it, and waits until the computer is connected. `startedBy` (`model` or `harness`) reaches an `onStart` hook; nothing shows it to people.

**The tool.** Offered only while the server can start a computer. It asks in every mode when the policy is `ask` and never when `always` (the approval check reads the policy; plan mode refuses it). Workspace calls with no computer attached fail with "No computer is attached to this project. Call provision_compute, then try again." (the error code stays `no_compute`, so the loop guard does not count it).

**The gate.** On a server that runs no commands itself (`hasLocalCompute: false`), a workspace call with no computer starts one first, in a Work chat as in a Code chat, when the policy is `always`; every call made meanwhile shares that start. A start that is still going after half a second is shown: the call writes a `workspace_status` event (`starting`, then `ready` or `failed` with the reason) to the run's stream, the window shows "Starting a computer for this project" under the transcript until it ends, and a computer that is already there shows nothing. The event is shown once and not saved. The start waits at most `compute.readyTimeoutSec` (default 60); no tool call has a time limit of its own while it waits (a command's limit counts from when it runs on the computer), so a slow image pull ends as a `timeout` that the next call picks up. With `ask` the call fails and names the tool, so the person sees the question. A server that runs commands itself never provisions: this machine serves.

**`ProcessProvisioner`.** Starts the server binary as a `compute` role child with the token in its environment, a data folder per person and workspace, and an environment of its own (the server's variables are not passed). It is not isolation: it is for one person or a trusted group (decision 14). The children stop with the server.

**Folders and failures.** The server names a project's folder by a path of its own, which does not exist on a computer; the compute side now makes a missing absolute folder before a command or a files call (`workspace-folder.ts`), where before the command failed with "spawn /bin/sh ENOENT". A command that did not run or ended with a failing exit code (not 141, not one the person stopped) shows as a failure in the chat, and a failed automatic start says why. Where the files are on a computer, the server no longer makes the folder itself (see "Projects on the computer").

**Tested for real.** `provisioning.test.ts`: concurrent calls start once and a later call finds the computer; each typed failure; and a real child process, started through the real HTTP server's join endpoint, runs a command for a Code chat's first call (the chat's call is held while it starts, then runs on it, and a later `provision` finds the same computer). `hub-compute-config.test.ts`: the config and its defaults.

**Not done, said plainly.**

- Docker and Kubernetes provisioners: built later (Step 4 as built). Sleeping and waking are done through the idle stop and the forgetting of a started computer that stays away; the files do not survive them ("Projects on the computer").
- Profiles: `profiles()` and the tool's `profile` argument exist; no provisioner defines any, and `allowedFor` is not implemented.
- A start through the `provision_compute` tool shows no progress line of its own (a start by the gate does, see above); the shared transcript card for a gate start is not built, and the model learns of it only because calls work.
- No approval for the harness start under `ask` (it does not start one).
- A chat with no project uses a scratch folder per chat on the person's computer (`<root>/scratch/<chat id>`), under the workspace `''`, which serves all of their workspaces.
- The idle stop exists (`compute.idleExitMinutes`). There is no awake-time limit (decision 5) and no per-user count of concurrent running computers, only the count of computers a person has (`maxRuntimesPerUser`).
- The run context does not say "compute: not attached".
- Not run here: the container-based provisioners against a real engine or cluster.

## Step 8 as built (shared state)

With a Postgres `PENGY_DATABASE_URL`, several control processes can run on one database and act as one for sign-in, live chats and runs. Any other database keeps the single-process behaviour; nothing changes there.

**Messages between processes.** `Notifications` on the database backend (`postgres/notifications.ts`) wraps `LISTEN` and `NOTIFY` on one connection kept outside the pool, reconnects with a growing wait and listens again to every channel. Messages sent while it was down are not replayed. `OverflowChannel` (`cluster/overflow-channel.ts`) carries messages of any length in publish order: over 7000 bytes the body goes to `server_bus_overflow` and the notification names the row.

**Shared tables** (domain `state`, no owner column, never exported with a person's data): `server_sessions`, `server_pairing_codes`, `server_bus_overflow`. `DatabaseSessionStore`, `DatabasePairingStore` (`take` is one `DELETE ... RETURNING`) and `DatabaseEventBus` (`apps/server/src/state/shared.ts`) replace the in-memory ones. BYOK keys stay in memory.

**Chats.** `Cluster` (`cluster/index.ts`) has two jobs.

- _Changes._ Every chat change is published and delivered to the windows attached to the other processes. A process that holds the chat in memory folds the change into its copy and keeps the highest number it has seen. A chat opened on a process that does not run it asks the process that holds its lease for the live state (a run under way, an approval waiting), which is in no log yet.
- _Sequence numbers._ Taking a chat's lease raises its epoch, and numbers start at `epoch * 2^24`, so a new holder's numbers are always above the old holder's and a window that sees the jump fetches the chat again. Only with a cluster; one process numbers as before.
- _Steering._ A request that steers a run (send, stop, approve, answer, queue changes, steer, resume, compact) that lands on another process is carried out by the process that holds the lease, as the same person (`runAsOwner`), and its answer comes back. A request that starts a run goes to the process the owner's computer is connected to.

**Computers.** `compute_runtimes.node_id` records which process each computer is connected to (migration `0004_runtime_node`). A process clears its own rows at start, announces changes on `pengy_runtimes`, and the others read the records again. `RuntimeRegistry.nodeFor` names the process to send a run to.

**Copies kept in each process.** A change one server makes is announced (`Synced`, over `pengy_notice`) and the others read it again, so what each holds is current within a moment. The servers must share the data folder (`ReadWriteMany`); the notice says what to read, the files hold the data.

- _Chats' cache_ (`ThreadStore.metaCache`: owner, model, mode, sandbox, workspace): every write announces the chat, and the others read its row and modes again, or forget it when it is gone.
- _Each user's settings and secrets_ and _each user's connectors_ (`boot/routing.ts`): a write to their files announces the owner. A server that has that user's container open reads them again in place; connectors are reloaded, which reconnects their clients. What is built from them (agents) is told to rebuild. One without the container open reads them when it opens it ([user-scopes.md](user-scopes.md)).
- _Plugins_ (`PluginManager.reload`) and _skills_ (read from disk on each use; only the rebuild is passed on).
- Feature settings were already read from their file on each call.

**Files.** A window's request for a chat's files or repository (`files:read`, `files:upload`, `files:delete`, `files:tree`, `files:changes`, `files:turnChange`, `files:search`, `git:state`, `git:changes`) is passed to the server the owner's computer is connected to when that is not the one it reached, and the answer comes back (`ipc/workspace-forwarding.ts`; bytes are carried as base64). A chat's job list and clear go to the server running the chat, else to that one. Tested with a real computer joined to one of two server processes, asking the other.

**Chart.** `replicas` above 1 needs a Postgres database and `persistence.accessMode: ReadWriteMany`; the chart refuses otherwise, rolls updates instead of recreating, and gives each pod its own name for the leases (`PENGY_NODE_ID`, from the pod name). A name is otherwise kept in the configuration folder, which the pods share.

**Tests.** `tests/main/shared-state.test.ts` and `tests/main/cluster.test.ts` run two sets of stores on a real Postgres; `tests/main/server-replicas.test.ts` starts two real server processes on one database and checks that a change made through one is heard by a window on the other and that the data is one. Each file uses its own database (`rls_shared`, `rls_cluster`, `rls_replicas`), made beside `rls_test` in `.github/workflows/check.yml`.

**Not done, and limits.**

- A job's output and a kill, asked for by the job's id alone, are answered only by the server that started it; the chat's job list and clear are passed on.
- Chat titles in the cache are not announced; they are shown from the database, and a peer's cached title is updated the next time any other change to that chat is announced.
- A file passed between servers travels as text through the database, so reads and uploads are limited to about 24 MB.
- A run that needs a BYOK key runs where the key is. If a start is passed to another process, the key is not there and the run fails; BYOK and several processes do not mix yet.
- Messages sent while a process had lost its database connection are not replayed. A window sees a gap and fetches the chat again; a steering call times out after 30 seconds.
- `LISTEN` breaks behind a pooler in transaction mode: connect the control process directly or through a session pooler.
- The Helm chart and the smoke script were not run (no Kubernetes or Docker here).

## Projects on the computer

**The gap.** The server named a project's folder on its own disk (`<data>/projects/<id>/files`, `<data>/scratch/<chat>`, or a "Work" or cloned folder made by the server), checked a linked folder on its own disk, and sent that path to the computer as the place to run. On a server that runs no commands itself the path did not exist there.

**Where projects live.** A computer says where it keeps projects when it connects (`workspaceRoot` in its hello; `PENGY_WORKSPACE_ROOT`, else `workspace` in its data folder). The server keeps it with the runtime record (column `workspace_root`), so every server knows it and it stays while the computer is away. `RuntimeRegistry.workspaceRootFor` chooses the computer the way `runtimeFor` does. `ProjectStore.computer` (`project-computer.ts`) turns that into folders: `<root>/projects/<project id>/files`, `<root>/scratch/<chat id>`, or the linked folder as given. A server that runs no commands itself (`hasLocalCompute: false`) assumes `compute.workspaceRoot` (default `/workspace`) before any computer has said, and starts computers with the same value, so the first call of a new chat already names the right folder. A desktop or single-user server with its own compute is unchanged. The computer makes a folder when something first uses it.

**Linking and checking.** With the files on a computer, creating or changing a project checks its folders by asking the computer (`panel.stat`), not this server's disk; a folder the computer says is not there is refused, a computer that cannot be asked (not connected here) is trusted, and the missing-folder list asks the computer too. Folders are cleaned as plain paths (no `..`, no closing slash) and may not contain one another.

**Choosing a folder, and cloning.** New operation `tree.folders` lists the folders inside a folder of the computer. `compute:folders` (path, workspace) returns them, starting at the project folder, and starts a computer first if the server can and none is connected. `compute:clone` (address, workspace) clones a repository into `<root>/repos/<name>-<id>` on the computer, with the network, through the computer's own git egress (a credential the person marked "don't ask", or a public repository; a credential that needs a chat's approval cannot be used outside a chat). Only `https://`, `ssh://` and `git@host:path` addresses made of plain characters are accepted, quoted, so nothing in an address reaches a shell. The server's cloud-project wrappers (`projects:create` and `projects:update`) use these when the files are on a computer, and keep making the "Work" folder and cloning on the server's disk only when they are not. The project dialog's cloud code field has a Browse button that opens the folder browser (`ComputerFolderDialog`).

**Scratch space, sleeping and waking.** A started computer's files are scratch space and go with the computer: an `emptyDir` in a pod, the container's own folder in Docker (a tmpfs the person owns when the container runs as them). There is no generated volume, no claim and no storage setting; `compute.persistWorkspace`, `volumeSize` and `storageClass` are refused with a message. Work that must last is kept in git, in blob storage, or on storage the administrator names (`compute.backing.workspace`, or a location holding the root). The compute image's user is fixed at 10001 for a computer without the person's own ids. A started computer stops itself after `compute.idleExitMinutes` (default 30, 0 for never; `PENGY_IDLE_EXIT_MINUTES`) with no request and no running job, and anything not saved elsewhere goes with it. A computer the server started (label "Started for this project") that stays away for two minutes is forgotten, so its place in the person's quota is free and the next call starts a new, empty one; one a person joined by hand is never forgotten. Work in git is looked after in two places. A code chat on such a computer is told in its instructions to keep its work on a branch of its own (`pengy/<first 8 characters of the chat id>`, or under `git.pushBranchPrefix`), to commit after each change and to push it. When the model is about to finish, the server asks the computer for repositories with changes not committed or commits no remote has (one read-only `sh` command; no hooks, no network). If there are some, the model is sent back with what is unsaved and the branch, twice at most; it is never failed for that. The computer's own idle stop waits while its repositories hold such work, for `PENGY_UNSAVED_GRACE_MINUTES` (default 240, 0 for no waiting), and then stops anyway. Files that are not code are kept through the `outputs` folder. A chat on such a computer (work or code) is told to put what the person should keep in `outputs/` in its main folder, and, if that folder is a repository, to exclude it from commits. When the model is about to finish, the server lists `outputs/` with one read-only `sh` command (files only, four levels deep, hidden files and links left out, 40 at most), reads each new or changed file over the computer's own file access (`panel.readBytes`) and stores it as a file artifact of the chat, as the owner and under the owner's storage limits. The artifact is named by the path without the extension (folders joined with `›`) and its format is the extension; a changed file becomes a new version of the same artifact. The computer holds no storage credential and has no route to the store. A file that cannot be kept (empty, over 30 MB, over the person's quota) is told to the model once, while it can still change it, and the run still ends. The model also has `publish_file(path)` for a file anywhere in its folders, offered wherever the server can read the computer. The files panel opens a file of a format no editor handles as a card with a download button. What each file was when it was stored is remembered in the server's memory only, so after a server restart a file is stored again as a new version. A chat that comes back to a computer that was started again is told so once, at the start of the run (the first turn of a chat is not): what it made before is gone, and in a code chat its pushed work is on its branch. The computer holds the mark (`<root>/.pengy/chats/<chat>`), so the server keeps nothing and a server restart changes nothing; a computer whose root is unknown, or that cannot be asked, is not told. Not built: a person is not shown a card when work stays unsaved or a file could not be kept (only the model is told, and it is told to say so); nothing is cloned or fetched back onto a computer that starts empty, which was judged not worth its cost (a new place to store clone addresses, a server-side clone and new failure modes, to save the model one `git clone`); `publish_file` follows a link inside the folder on a remote computer, so it can keep what the link points at; nothing is stored for a file made after the last turn ended.

**Tested.** The folder checks, the listing, the clone command and what it refuses, the browse path rules, the project store with the files on a computer (folders named, nothing made on the server, linked folders asked of the computer, missing folders), the root told in the hello and kept in the database, the ranking of computers, the forgetting of a started computer, the idle stop, the claim, mount, user and refusals in the Kubernetes provisioner, the Docker volume, the config, and the folder dialog's request handling. **Not run here:** a real cluster or Docker volume, a real clone from a git host, the folder dialog in a browser, and the idle stop in a real pod.

## Locations and the person's own identity

Section 3.6 of the Hub plan (shared mounts and home directories) is built for the Docker and Kubernetes provisioners, not for staging. What it does, and where it differs from the plan:

**An example**: sign-in gives `sub`, `uid` and `gid`; each person's home is an NFS directory, and projects live in it.

```yaml
authenticators:
  company:
    module: '@mempengy/authenticator-oauth2'
    options: { ... }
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

**Who the person is.** The sign-in's `attributes` map (for example `uid`, `gid`, `username`) already reached the session. A server now tells `PersonIdentities` the groups and attributes of each request that carries a session, and writes them to the table `compute_identities` (one row a person, migration `0006`) only when they change. Starting a computer reads that row, so a computer started by a chat run, which has no browser session, on any server of the cluster, gets what the sign-in last said. Nothing comes from a client or from the model. A person who signed in with no Hub has no identity, and a template that needs one fails with `invalid_identity` and the words "Your account has no username. Ask your administrator."

**Locations.** A `locations` list in the Hub config (`id`, `name`, `path`, `access`, `visibleTo: [group:name]`, `delivery`, `isolation`). Paths may use `{identity.<attribute>}`. Each value is one safe path segment: a value with a slash, `..`, a backslash or a NUL byte is refused. At start-up the list is refused when ids repeat, paths overlap (a per-person path overlaps anything that could be the same directory), or a template names an attribute no authenticator maps.

**Backing.** `compute.backing` says where each location's files are, by location id: exactly one of `nfs: { server, path }`, `pvc` (an existing claim), `hostPath`, and an optional `subPath`; paths and `subPath` may name the person and `{workspaceId}`. The key `workspace` backs the person's projects instead of scratch space. The Hub never reads what backs a location.

**What a provisioner says (`serves`).** Per location: `mount`, `stage` (always false: staging is not built), `scoped` (the backing is per person), `enforcesReadOnly` (a read-only mount is enforced by the platform). `ComputeProvisioning.use` stops the server at start-up with a plain message when a location has no backing, is listed `isolation: scoped` but backed by one directory for everyone, is read-only but cannot be kept so, or the provisioner has no `serves` (the process provisioner). Kubernetes attaches `nfs`, `pvc` and `hostPath`; Docker attaches `nfs` (through the engine's `local` volume driver) and `hostPath`, not `pvc`.

**Running as the person.** With `uid` and `gid` in the identity, the pod runs as them (`runAsUser`, `runAsGroup`, `runAsNonRoot`), the container with `User: uid:gid`. A `uid` without a `gid` (or the other way round), a value that is not a whole number, root, and anything below `compute.minUid` (default 1000, never below 1) are refused before anything is made. There is no `fsGroup` for storage the person owns, because network filesystems ignore it; a volume the cluster generates still gets `fsGroup: gid`. Without ids the computer runs as the image's user (10001), as before. Supplementary group ids are not passed: the plan's `groups` are group names, not numbers.

**Where projects go.** `compute.workspaceRoot` may name the person (`/homes/{identity.username}/pengy`). The server renders it when it starts the computer and passes the result. When the root is inside a delivered location, or `backing.workspace` names storage, the files are on that storage; otherwise they are scratch space and the computer makes the folder itself. `compute.homeLocation` names the location whose path becomes `HOME`; without it, a person running as their own ids gets `HOME=/data`. The server's own assumption of the root before a computer has spoken uses the identity it already holds; if it holds none, it assumes nothing.

**The image.** `/data` is mode 1777 so any user id can write to it, and nothing in the compute image depends on user 10001.

**Differences from the plan.** `{projectId}` is not a template value, because a computer belongs to a workspace, not a project (`{workspaceId}` is, in `backing` only). There is no per-project mount, and projects do not store a location id plus a relative path: a chat uses a location by its path inside the computer. There is no browse or open check on a location in the interface, so `visibleTo` is applied when the computer is started and a change of groups reaches a computer when it is next started. Provisioners are the two bundled ones, not loaded modules, so `context.render` is the shared `renderTemplate`. Claims are re-read when a session is refreshed, and a running computer keeps its identity until it ends.

**Not done, said plainly.** `stage` delivery. Kerberos tickets, EOS and CephFS keyrings (a site's own CSI driver is the way; `pvc` can name a claim it provides). Supplementary groups. Clusters whose pod security admission is `baseline` or `restricted` forbid inline `nfs` and `hostPath` volumes: use `pvc` there, bound to a volume the administrator made. Nothing here ran against a real NFS server, cluster or Docker engine: the pod and container requests are checked as data against a fake API, and the sign-in, storage and start-up checks run for real.

**Tested.** `locations.test.ts` (templates and unsafe values, the list and its start-up checks, backing, the ids a computer runs as, the identity store and its table), `provision-locations.test.ts` (the pod and container requests for NFS, host and claim sources, read-only mounts, ids, `HOME`, the refusals, `serves`, `use` refusing at start-up, the start with this person's root and locations, and a provisioner's refusal passing through as itself), and `hub-auth.test.ts` (the session tells the identity store, and signing in alone does not).
