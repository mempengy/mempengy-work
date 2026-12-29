# Design spike — run the agent in the user's container

**Proposal for review.** Every server turn runs in a Docker container or Kubernetes pod. The control plane owns durable state, credentials and provisioning. Compute runs the same agent, tools and local workspace as Desktop. A warm container serves successive turns until idle. Desktop keeps its local execution path.

The first experiment should prove that a chat can run a script from an installed plugin, lose its container, and continue from the saved checkpoint in a new container. The second turn should work even if the control plane restarted between turns.

## What changes

Today [server boot](../apps/server/src/boot-core.ts) builds the agent, sessions and runs. [Desktop boot](../apps/desktop/src/bootstrap.ts) uses the same core factories. The server reaches a computer through [routed workspace calls](../packages/core/src/workspace/routed.ts). [Compute](../packages/core/src/workspace/remote/compute-main.ts) owns a local workspace and jobs, but a chat can finish entirely on control before any computer starts. The [first workspace call](../packages/core/src/boot/code-attach.ts) can trigger provisioning.

Move that decision to turn admission. Even a text-only turn needs compute. Keep the existing outbound connection and use it for **whole turns**, durable state operations and user interaction. A tool reading a file or running a command stays inside the container.

| Responsibility | Control plane | Compute plane |
| --- | --- | --- |
| Chat | Authenticate, admit and queue messages, assign a runtime, hold the run lease | Execute the turn, including hooks, helpers, steering, approval waits and cancellation |
| Agent | Supply authorized inputs and broker model requests | Build prompts and tools, run the loop, compact context and produce checkpoints |
| State | Own DB and blob stores, enforce ownership and quotas, publish session deltas | Read scoped inputs, submit changes, cache working copies |
| Extensions | Manage installs, settings, approvals and connector credentials | Load the installed revision and execute skill scripts and local connectors |
| Workspace | Select and provision a container, route file panel requests | Set up projects, run local file, shell, search, git, job and snapshot operations |

This revises the placement decisions in [Stage 3](./stage-3-roles-and-topology.md). The stable interface for tools remains [Workspace](../packages/core/src/workspace/). The new boundary is between the turn runner and the services it needs.

## One message through the system

1. The browser or Desktop place submits through the existing RPC. Control resolves the signed-in owner and the thread's workspace, checks access and records the submission once. Give each submission a durable ID so retries and concurrent starts share the same work. A queued message stays queued until eligible.
2. Control reserves the runtime and calls [ComputeProvisioning](../packages/core/src/provisioning/service.ts). Reuse a ready container or start one. The proposed unit is **one container per owner and workspace**, shared by that workspace's chats. A user with one workspace gets one container. An empty workspace ID means the owner's default workspace, never a wildcard. This preserves project placement and keeps full access within one workspace.
3. The container dials out. Control binds the connection to the provisioned runtime and generation. Compute verifies the agent release, prepares the workspace and copies the installed extensions. A connected socket alone is insufficient for readiness. A failed setup leaves the submission retryable and reports the cause to the user.
4. Control acquires the thread lease and sends a start command with the submission ID, thread, epoch, workspace, settings revision and extension revision. Compute restores the checkpoint and required files, then executes locally. The same start ID and epoch can be acknowledged again without starting a second loop.
5. Compute sends ordered events and explicit store operations. Control commits durable changes under the lease, folds session state and publishes the existing numbered deltas. Approval answers, steering and stop requests follow the same runtime and epoch. A reconnecting client can still fetch a fresh snapshot.
6. Compute finishes its hooks, publishes outputs and flushes the final checkpoint. Control records the outcome, releases the lease and dispatches the next eligible turn. The container stays available. A job completion that wakes a chat uses the same admission path.

History browsing, settings and installation work while compute sleeps. An explicit workspace action such as opening a file or cloning a repository can start the container before the first turn. Store project metadata on control and resolve physical paths on compute. Remove the control-side folder creation and clone fallback in [server boot](../apps/server/src/boot-core.ts).

## Share Desktop's runner

Extract a common runner from [agent boot](../packages/core/src/boot/agent.ts), [run boot](../packages/core/src/boot/runs.ts) and [AgentService](../packages/core/src/agent/service.ts). Inject a local workspace, a model provider, a checkpointer, settings, extension sources and narrow store interfaces. Desktop supplies its existing in-process implementations. Compute supplies the same local workspace and sandbox with control-backed adapters for durable operations. Keep the headless feature filter for features that need a native window.

Split admission from execution in [MessageSubmission](../packages/core/src/message-submission.ts) and [RunCoordinator](../packages/core/src/runs.ts). Preserve feature hooks that claim a message before dispatch, including side chats and helpers. Run each hook once at its owning stage. Route model-backed titles, compaction, resumes and background work through compute too. Keep control-side session recovery and window delivery independent of agent construction.

The largest dependency is storage. The factories currently open a database, hydrate caches, wire feature databases and sweep orphans. A compute process must hydrate only its assigned scope. Keep migrations, global recovery and orphan sweeps on control. Start with typed operations for a plain chat. Inventory feature calls through [FeatureContext](../packages/core/src/contrib-host/types.ts) before enabling each headless feature. A feature that requires a database needs a scoped service behind the feature API. Avoid a generic SQL tunnel or a second writable copy of the library.

Retain the outbound transport, runtime registry and file panel operations. Remove per-tool forwarding, lazy attachment and the model-facing provisioning tool once the replacement works. The control process should boot without constructing an agent or a local command workspace.

## What survives a cold start

| State | Authoritative copy | Compute behavior |
| --- | --- | --- |
| Threads, messages, queue, approvals and run outcomes | Owner-scoped DB | Load the current thread and pending work on demand |
| Agent checkpoints and tool-result spill files | DB checkpoints and blob references | Restore the graph and materialize referenced files at their original virtual paths |
| Settings, permissions, installed versions and enablement | Owner-scoped DB with revisions | Apply a sanitized snapshot at admission |
| User skills, plugin files and attachments | Owner-scoped blobs referenced by DB records | Copy extensions at boot and fetch attachments as needed |
| Artifacts and published outputs | Existing artifact DB and blob stores | Publish through control before acknowledging completion |
| Project files, caches, processes and local snapshots | Container lifetime unless explicitly backed | Recreate project directories and reconnect approved storage on startup |

[DatabaseSaver and the spill directory](../packages/core/src/boot/agent.ts) currently have different lifetimes. A transcript alone cannot restore an agent that refers to a large tool result. Upload referenced bytes before committing the checkpoint that names them. Keep the previous complete checkpoint usable if the upload fails. Collect abandoned blobs separately. Preserve rewind, fork, compaction and deletion semantics.

**Workspace assumption.** Keep today's [scratch policy](./provisioning-guide.md#8-where-files-live). A cold start restores the conversation and extensions, but an unpushed edit in a scratch repository disappears. Preserve the fresh-computer notice, unsaved-work grace, output publishing and explicitly configured per-user backing. Keep the workspace path stable across starts. If the product requires arbitrary files to survive idle exit, choose persistent per-owner backing before rollout. Copying a live home directory into blob storage would also capture caches, credentials and untrusted executables.

## Install once, copy on startup

[Extension boot](../packages/core/src/boot/extensions.ts) currently builds plugins and skills from shared user paths. [PluginManager](../packages/core/src/plugins/manager.ts) writes a state file and an installed tree. [Settings](../packages/core/src/settings/index.ts) uses per-owner files. Move server authority for these records to the DB and blob store. Keep the Desktop file adapters.

1. Control stages and inspects the candidate using the existing install checks. Store exactly the approved bytes, including executable scripts, under an owner-scoped blob key. Commit the install record, digest, enabled state and new manifest revision together. Failed installs leave the previous revision intact.
2. On every cold start, control sends the current manifest and streams the referenced content over the authenticated connection. Include built-in skills in the pinned release. Keep project skills in the project. Filter connector definitions and settings to remove secrets. The container receives no storage credentials.
3. Compute checks sizes, hashes and paths before publishing a complete local tree. Reject escaping paths, links and special files. Use the existing skill layout so file tools and shell scripts agree on [the skill mirror](../packages/core/src/skill-mirror.ts) and `$PENGY_SKILLS`. A partial copy never becomes ready.
4. A warm container compares revisions before the next turn. Stage a changed revision separately and switch atomically. Keep an active turn pinned to its revision. Revoke remote connector access immediately when disabled. A local script already copied into a full-access container remains readable until that container is destroyed.
5. Route explicit install, update and removal requests from the UI and [settings tools](../packages/core/src/agent/tools/settings-tools.ts) through control. Local edits to copied files are ephemeral. Revalidate a cached tree before reuse or rebuild it from the approved bytes. Never infer an install from a directory scan.

## Full access and the immutable agent

Full access means the agent can read, write and execute anywhere the container's operating system permits. Its working directory starts in the project. It can leave that directory, inspect other mounted locations, install packages and modify its own working files. It gets the container's network reach. The container is the isolation boundary.

[SandboxManager](../packages/core/src/sandbox/index.ts) already chooses direct execution when sandboxing is disabled or an unsandboxed command is approved. [ContainerIsolatedProvider](../packages/core/src/sandbox/container.ts) runs commands directly and relies on deployment-level network policy. Use the Desktop sandbox selection and approval flow. For restricted mode, require a working inner sandbox if the UI promises workspace-only writes or per-command network restrictions. Fail closed when those guarantees are unavailable.

The [file backend](../packages/core/src/agent/agent-factory.ts) currently interprets absolute paths as workspace-relative. For full access, expose real container paths through the local Workspace implementation and update the prompt and path mapping together. Preserve explicit virtual skill and history routes. Test that a shell and a file tool can both edit the same file outside the project. Keep plan mode, tool approvals and remote authorization separate from filesystem reach.

**Bake the complete agent release into the compute image at `/app`.** Package the entry point, dependencies, compiled features and built-ins together, owned by root and unwritable by the non-root runtime user. Protect every parent directory, interpreter and launcher the same way. Pin the image by digest and check protocol compatibility before accepting turns. Resolve imports from the release, with no writable dependency search path or startup hooks. Put the workspace, home, caches and extension copies on separate writable storage. The current Dockerfile gives `pengy` ownership of `/app` and its contents, so this requires a build change.

Run unprivileged with no privilege escalation, dropped capabilities, no host namespaces, no engine socket and no Kubernetes service account token. Reject overlapping mounts and shared writable tenant roots. The existing [Docker](../packages/core/src/provisioning/docker-provisioner.ts) and [Kubernetes](../packages/core/src/provisioning/kubernetes-provisioner.ts) provisioners are the enforcement points. Restrict egress to the control endpoint and destinations permitted by deployment policy. Block cloud metadata, management APIs and other tenants.

Root-owned image files protect the installed code. **They cannot protect a live process from arbitrary commands with the same identity.** A command may kill the runner or misuse its connection. Treat the entire container as untrusted. Keep model keys, Desktop BYOK, git credentials, connector tokens and database and blob credentials on control. Broker model streams, authenticated connector calls and git egress there. Run local stdio connectors only with secret-free configuration. A connector that requires a secret in its process needs a control-side adapter before it can be offered.

Replace the [persistent compute credential](../packages/core/src/workspace/remote/join.ts) with a single-use bootstrap and renewable, short-lived runtime authority. Assume any credential visible inside the container can be copied. Bind it to one runtime generation and limit every request to its assigned owner, workspace and active operation. Derive scope from the authenticated connection. Require independent user authorization for approvals, administrative changes and new grants. If live process integrity is a requirement, it needs a separate protection boundary.

**Authorization limits.** A compromised runner can fabricate an event or a model request. Control must enforce model selection, usage limits, allowed connector operations and git destinations independently. A shell command can also read any plaintext already present in the container, including another chat's working files. Treat the workspace as the trust boundary for all its chats. Where a user needs isolation between projects, place them in separate workspaces.

## Lifetime, failure and fencing

Use a durable runtime record keyed by owner and workspace, with a generation, provisioner resource ID, connection owner, readiness and last activity. The existing in-process start map coalesces local requests. Add a DB reservation so two control replicas cannot create competing containers. Reconcile incomplete starts by resource identity after a restart.

**Starting → ready → draining → removed.** Ready includes both running and idle periods. The [current idle watcher](../packages/core/src/workspace/remote/compute-main.ts) checks workspace activity and jobs. Count active turns, model waits, pending approvals, jobs, file requests and final writes. Start the idle clock when the last activity ends. Heartbeats never reset it. Retain `idleExitMinutes` with the existing 30-minute default and zero to disable. Apply the existing unsaved-work grace on scratch storage.

Control atomically claims an idle generation for draining only if no work is reserved. New work either cancels the idle decision before that claim or waits for a replacement. Revoke authority, stop the specific resource and reconcile deletion. Extend [ComputeProvisioner](../packages/core/src/provisioning/types.ts) with targeted stop and discovery. Remove the [shutdown-wide stop](../packages/core/src/boot/services.ts) for server restarts. A healthy pod reconnects to another control process without losing its workspace.

Move lease acquisition from [AgentService](../packages/core/src/agent/service.ts) to control dispatch. Control renews while the assigned runtime is healthy. On each incoming operation, validate the generation, thread, submission and epoch, restore owner and lease context, and use the existing [fenced transaction](../packages/core/src/run-leases.ts). Require a live assignment at the boundary because the existing fence permits late writes until the next epoch. Deduplicate retried writes by operation ID. Acknowledge only after commit.

On a short disconnect, pause new effects and reconnect to the same generation. If the lease expires or compute dies, reject late writes, end the turn as interrupted and offer resume from the last committed checkpoint. Never automatically replay a shell command or external action with an uncertain outcome. A lost Desktop key requires a new lend from Desktop.

## Deployment and migration

- **Server topology.** Remove `solo`, `team`, `all`, the shared-trust override and the independent loop role from [role resolution](../apps/server/src/roles.ts). Require a Docker or Kubernetes provisioner for every server, including a single-user server. Reject local, process, unprovisioned and manually joined computers as execution targets. Apply the same checks to CLI, environment, Hub config, doctor, Compose and Helm. An unavailable provisioner leaves turns waiting or failed with a clear reason.
- **Upgrade.** Stop accepting new runs and drain existing ones. Back up DB, blob storage and server files. Import per-owner settings and approved extension bytes idempotently. The old shared plugin and skill directories have ambiguous ownership. Require explicit owner assignments or reinstallation. Never replicate the shared tree to every user. Preserve thread IDs, checkpoints, spill references and existing project backing. Require an explicit import or mount for legacy host folders.
- **Cutover.** Deploy matching control and compute protocol versions. Revoke legacy join credentials, verify a cold start and retire old executors. Keep the backup and migration report until the imported installations and resumed chats are verified. Update the architecture, server and CLI READMEs, provisioning and Helm guides, examples, Desktop place capabilities and user-facing access wording together.

## Experiments and acceptance criteria

| Order | Experiment | Pass condition |
| --- | --- | --- |
| 1 | Extract the runner and use a fake streaming model with a real local workspace | Desktop and compute produce equivalent tool calls, approvals and transcript events. A text-only server turn starts compute. Control never executes a command. |
| 2 | Run two users with different copies of the same plugin | Each script sees its own files. A corrupt copy blocks readiness. A warm update appears on the next turn. Cold resume reads a previous large tool result. |
| 3 | Race two admissions, idle deletion, reconnect and lease takeover | One runtime per scope, one execution per submission, no stale writes. A long model wait survives the idle interval. A control restart preserves the pod. |
| 4 | Exercise Docker and Kubernetes with full access | Shell and file tools can write outside the project. Writes, renames and replacement of the agent bundle fail. No host sockets, storage credentials or other users' files are reachable. Restricted mode fails closed without its sandbox. |
| 5 | Migrate a legacy installation and run representative features | Existing chats resume, ambiguous installs require assignment, job wakes and helpers use compute, and every legacy server launch path rejects local execution. |

Extend the existing role, workspace, provisioning, run-failover, plugin reload, ownership and Helm tests. Measure cold start time by phase, bytes copied, warm turn latency and the number of control requests per tool call. The simplest performance check is a local file search that makes zero workspace RPCs.

This spike traces the current code and proposes the contracts. The experiments above require implementation and real container tests.

## Implementation plan

Deliver these stages in order. Keep the existing server path available during development behind the existing deployment boundaries. Switch production traffic only after the complete feature and migration checks pass.

1. **Define the runner and transport contracts.** Inventory every headless feature's hooks, stores, jobs, side chats and model calls. Specify versioned turn commands, event acknowledgements, cancellation, approvals, streaming model calls and scoped store operations in the shared protocol. Define durable submission and operation IDs and how owner, workspace, runtime generation and lease epoch are validated. Identify calls that need a feature API seam. Exit when the contract covers every current run entry point and Desktop can still use its local interfaces.

2. **Extract shared execution.** Split admission and session delivery from execution in `MessageSubmission`, `RunCoordinator`, `AgentService` and the boot factories. Inject narrow dependencies for checkpoints, features, settings and model access. Keep Desktop on in-process adapters and introduce a compute runner with a local `Workspace`. Check existing agent, hook, queue, approval, helper and Desktop tests. Add parity tests for the new boundary.

3. **Build scoped control services.** Add explicit owner-scoped operations for threads, transcripts, checkpoints, artifacts, feature stores and blob access. Implement streaming model and credential-bearing connector brokers on control, including managed models, Desktop BYOK and git egress. Carry the run epoch into every run write and deduplicate retried operations. Enforce authorization on control for every operation. Verify cross-owner rejection, expired leases, reconnect retries and secrets absent from compute.

4. **Persist settings and extensions.** Introduce server DB records and blob-backed, owner-scoped extension manifests. Keep Desktop's file-backed implementation. Implement staged installation, digest verification, atomic revision publication and per-turn revision selection. Copy approved files into compute at startup and refresh warm containers before a new turn. Migrate settings and extension ownership with an explicit mapping for shared legacy files. Test partial uploads, failed installs, concurrent changes, two owners and cold restart.

5. **Persist complete run state.** Move spill bytes needed by checkpoints into blobs and publish them before their referencing checkpoint. Preserve fork, rewind, compact, delete and recovery behavior. Test a cold resume with a large tool result and a failed upload, ensuring the last complete checkpoint remains usable.

6. **Provision and dispatch whole turns.** Add durable owner/workspace runtime reservations and generation-aware readiness. Start compute at admission, including text-only turns. Bind the authenticated connection to its assignment, dispatch idempotent turn commands, and route events, steering, approvals, cancellation and job wakes. Control owns and renews the lease. Test concurrent admission, duplicate delivery, reconnect, takeover, stale writes and interrupted external effects. Keep the file panel working through the workspace interface.

7. **Build and operate the compute image.** Change `apps/server/Dockerfile` and the image build so the complete agent, dependencies and parent directories are root-owned. Run as non-root and make workspace, home and caches writable. Configure Docker and Kubernetes provisioners with no privilege escalation, dropped capabilities and no control-plane credentials or host management mounts. Pin image digests and verify protocol compatibility. Exercise shell and file access outside the project and confirm the runtime user cannot replace the installed code.

8. **Implement lifecycle and full access.** Extend the provisioner interface with targeted stop and discovery, reconcile resources after control restart, and remove shutdown-wide termination. Track active turns, approvals, model waits, jobs and file operations for idle decisions. Atomically drain idle generations and preserve the existing unsaved-work grace. Extend local workspace path handling and prompts for container-wide file access in full-access mode. Verify restricted mode against its promised sandbox behavior. Test idle races, long model calls, restart and cold reprovisioning.

9. **Cut over deployments and migrate.** Drain legacy runs, back up and import state, verify ownership mapping and checkpoint/spill availability, then deploy matching control and compute versions. Remove solo, team, process provisioning, local server execution and manual joins as server execution targets. Update role validation, doctor, configuration, Compose, Helm values and chart tests. Retire legacy dispatch after migration succeeds. Update architecture, package READMEs and administrator guides in the same change set.

Run the repository checks for each change set. Before release, run real Docker and Kubernetes tests for image permissions, isolation, startup, idle deletion, reconnection and cold resume. Run Postgres-backed fencing and tenancy tests with `PENGY_TEST_POSTGRES`, and test configured backing storage and git against actual services. Measure cold startup, warm turn latency and extension-copy size.
