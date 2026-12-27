# Stage 3.3 design spike: splitting the Control Plane from the Compute Plane

This is the output of the spike that [Stage 3](./stage-3-hub-plan.md) asks for before 3.3 starts. It lists what the agent loop touches in-process, classifies each item, proposes where to cut, and estimates the work. It is a survey of the code at commit `9e3f47a`, not an audit: counts and names were read from the source, and anything not read is marked as such.

> **Superseded in part.** The cut line below (`RunDeps.agent`, with the whole loop in compute) is replaced by the proposal in [stage-3-roles-and-topology-spike.md](./stage-3-roles-and-topology-spike.md), which cuts at a workspace executor. The survey table and the risks here still apply to it.

## Summary

- **The cut can be narrow.** `RunCoordinator` already talks to the agent only through `Pick<AgentService, 'send' | 'resume' | 'answer' | 'compact' | 'stop' | 'latestCheckpointId' | 'title'>` (`RunDeps.agent`). Keep `RunCoordinator`, `SessionStore`, the queue, steering, wakes and approvals in the Control Plane. Run `AgentService` in the Compute Plane behind a `RuntimeAgent` proxy that implements that same `Pick`. The coordinator does not change.
- **A precedent exists.** `runHeadless` (`packages/core/src/headless/runner.ts`) already runs `AgentService` with the shell, edit, search, check, document, instruction and tool-group tools, plus every feature that needs no window and no `core-stores`, using no app stores at all. The Compute runtime is that, plus the client implementations below.
- **The LLM proxy is a small job.** `ProviderRequestContext` already accepts `apiKey`, `baseUrl` and `fetch`. The runtime builds the normal provider chat model with a `fetch` that sends the request to the Control Plane under the run token. The Control Plane adds the real key and forwards. No LangChain model subclass is needed, and provider quirks (caching, reasoning options) are untouched.
- **The expensive parts are the ones that read thread state synchronously and the features that own storage.** Thread metadata is read synchronously in eight places (`threads.cached`, `cachedResourceThreadId`, `cachedSandboxChoice`, `cachedHasMode`), the network approvals object is shared by three owners, and nine features declare `core-stores`.
- **Rough size:** 12 to 16 engineer-weeks for 3.3 as scoped here (see [Estimate](#estimate)), plus the provisioner work in 3.4. It splits into four steps that each leave the single-user server working.

## What the loop touches

Classes: **CP call** (the Control Plane owns it, compute calls it), **Local** (stays in compute), **Redesign** (does not map onto a call as it is).

| Dependency                                                                                                                         | Where it is used                                                                                                                        | Class                | Notes                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chat models and keys (`providers.resolveModel`, helper models, summaries)                                                          | `AgentService` deps                                                                                                                     | Redesign, small      | LLM proxy at the `fetch` level, described below. OAuth sign-in providers (`openai-chatgpt`) refresh tokens in the Control Plane.                                                                                               |
| Checkpointer (`DatabaseSaver` on the `checkpoints` domain)                                                                         | every graph step; `latestCheckpointId` is **synchronous**; `truncateTo`, `copyThread`, `deleteThread`                                   | CP call              | `DatabaseSaver` is already a write-through cache over `MemorySaver`. A remote saver loads the thread at run start, then writes behind.                                                                                         |
| Thread metadata reads (`threads.cached*`)                                                                                          | plan flag, sandbox choice, resource thread id, mode flags: 8 sites in agent, tools and features                                         | Redesign             | Synchronous today. Send a snapshot with the run request and push changes down as events.                                                                                                                                       |
| Thread and transcript reads and writes from tools                                                                                  | `chatTools` (`get`, `summary`, `listScoped`, `transcripts.load`, `searchScoped`), `planTools` (`setPlan`)                               | CP call              | Plain RPC.                                                                                                                                                                                                                     |
| Artifacts and comments                                                                                                             | `artifactTools`, `documentTools`, and features with `core-stores`: flow, html, visuals, office, a2ui, browser, worker, huddle, computer | CP call              | `ArtifactStore` reads and writes with versions, `holdCursor`, and binary reads (`getBytes`). Keep version checks server-side. Large bodies go through the blob routes.                                                         |
| Events to the chat (`SessionStore.emit` → `transcripts.appendEvent`, `threads.setUsage`, queue, broadcast)                         | every event of a run                                                                                                                    | CP, unchanged        | `SessionStore` stays in the Control Plane. Compute streams `AgentEvent`s up. Ordering matters, so each run's stream carries a sequence number and the Control Plane drops duplicates after a reconnect.                        |
| Run lifecycle (`RunCoordinator`, `RunSteering`, `Wakes`, hooks, titles)                                                            | start, steer, stop, queue, wake                                                                                                         | CP, unchanged        | Talks to compute through `RuntimeAgent`.                                                                                                                                                                                       |
| Approvals and `ask_user` (`interrupt()` and `Command` resume)                                                                      | `agent-factory`, `plan-mode`, `run-budget`                                                                                              | CP call              | The pause lives in the checkpoint. Resume is a new call to compute. Sleep after the grace window is safe only once the checkpoint is durable in the Control Plane.                                                             |
| Network approvals (`NetworkApprovals`)                                                                                             | shared by shell tools, `AgentService` and `RunCoordinator`                                                                              | Redesign             | Shell tools need a synchronous `isAllowed`. Send the user's allow list with the run, and turn a miss into an approval request as today.                                                                                        |
| `allowedCommands`                                                                                                                  | sync cache over `projects.allowedCommandsOf`                                                                                            | Redesign, small      | Snapshot with the run.                                                                                                                                                                                                         |
| Shell, sandbox, edit, search, check, document, instruction tools; `SandboxManager`, `SearchService`, LSP, git, codegraph, ast-grep | tools and features without `core-stores`                                                                                                | Local                | Proven by `runHeadless`.                                                                                                                                                                                                       |
| Background jobs (`JobManager`)                                                                                                     | `jobTools`; ends call `runs.workFinished`                                                                                               | Local plus a call    | Jobs run in compute. An end event goes to the Control Plane to wake the chat. Open question: what happens to a job when its container sleeps.                                                                                  |
| Turn snapshots (`SnapshotStore`, `TurnRecorder`, `ChangeTracker`)                                                                  | per-turn diff of the workspace, `transcripts.setTurnTrees`                                                                              | Split                | The private git snapshot repo needs the workspace, so it runs in compute. The result is stored through a call.                                                                                                                 |
| Attachments (`AttachmentStore` over blobs)                                                                                         | `resolve` and `content` before a run                                                                                                    | CP call              | The Control Plane resolves and puts content in the run request, or compute fetches by id.                                                                                                                                      |
| Skills, plugins                                                                                                                    | `skillSources`, `userSkillsDir`, `pluginsDir`: files under the server's data folder                                                     | Redesign             | Per-user files must be delivered to the runtime: a read-only mount, or fetched into the run's scratch. Not decided.                                                                                                            |
| MCP (`McpManager`, OAuth tokens in `mcp-oauth.json`)                                                                               | `mcp.tools()` per agent build                                                                                                           | Redesign             | Remote servers go through a gateway in the Control Plane, as the plan says, so OAuth tokens never enter compute. stdio servers run in compute.                                                                                 |
| Settings tools, feature secrets                                                                                                    | `settingsTools` (plugins, skills, MCP), `settings.featureSecrets`                                                                       | CP-side tools        | Run these as tools the Control Plane executes for the run. The agent must not change the permission matrix.                                                                                                                    |
| Feature host and feature databases (`openFeature`, settings and data dirs)                                                         | `createFeatureHost`                                                                                                                     | Redesign per feature | `memory` reads personal notes (`aboutUser`) and has no `core-stores`, so it still needs the user's data. `huddle`, `worker` and `computer` declare `runs` and start other runs, which becomes a call back to `RunCoordinator`. |
| Usage and metering                                                                                                                 | `usage` domain; `Meter` in headless                                                                                                     | CP                   | The LLM proxy sees every request, so it is the authoritative meter. Events carry the rest.                                                                                                                                     |

Not read for this spike: the individual feature main files beyond their manifests, `thread-hooks`, and the Electron-only paths. Each `core-stores` feature needs a short review when its turn comes.

## Proposed shape

```
Control Plane                                     Compute Plane (one runtime per workspace)
─────────────                                     ─────────────────────────────────────────
RunCoordinator, SessionStore, queue, wakes        RuntimeServer (HTTP + WebSocket, run token)
  │ implements RunDeps.agent                        │
RuntimeAgent  ── send/resume/answer/stop/… ──────▶  AgentService (unchanged)
  ▲                                                   ├─ tools: shell, edit, search, check, docs … (local)
  │  AgentEvent stream (seq, reconnect)               ├─ RemoteCheckpointer  ───────▶ checkpoint API
  └───────────────────────────────────────────────    ├─ ControlPlaneClient  ───────▶ artifacts, comments,
LLM proxy ◀── provider fetch + run token ─────────────┤                               chats, settings tools
MCP gateway ◀───────────────────────────────────────  ├─ proxied model fetch ───────▶ LLM proxy
Run-token auth on every route above                    └─ MCP via gateway
```

- **`RuntimeAgent`** is the single seam. On a single-user server it is replaced by the real `AgentService`, so nothing changes there.
- **The runtime dials out** with its run token over the Stage 2 transport (`RemoteTransport` already does HTTP RPC plus a reconnecting WebSocket). Events flow up on the socket. Calls the Control Plane makes down (`send`, `stop`) travel over the same socket.
- **Run token** (short-lived, scoped to `runId`, user and project) authorizes only: the LLM proxy, the MCP gateway, the checkpoint API, and the artifact, comment and chat APIs. Every route checks the token's user against the chat's owner. This is what [3.1 tenancy](./stage-3-hub-plan.md#tenancy) makes possible, so 3.3 cannot finish before it.
- **LLM proxy.** The runtime calls `provider.createChatModel(modelId, variant, { apiKey: runToken, baseUrl: proxyUrl, fetch })`. The proxy maps the path to the provider, swaps the credential, and streams the response back. OAuth providers refresh in the Control Plane. BYOK stays in the Control Plane's `KeyStore`, so a BYOK run is pinned to the replica holding the key (see [Replica implications](./stage-3-hub-plan.md#replica-implications)).
- **Run request.** `send` carries what compute needs and cannot ask for synchronously: the thread snapshot (plan flag, sandbox choice, resource thread id, mode flags), the allowed commands, the network allow list, resolved attachments, and which skills and MCP servers apply.

## Risks and open questions

1. **Checkpoint volume.** A checkpoint holds the whole message state. Writing one per graph step to the Control Plane could be heavy for long chats. Measure the size on a real long run before choosing between full writes, deltas, or a local write with batched flush. Approvals and sleep need the flush to complete first.
2. **Event ordering and loss.** A dropped socket must not lose events or duplicate them. Needs sequence numbers, a bounded buffer in compute, and replay from the last acknowledged sequence.
3. **Jobs across sleep.** A background job dies with its container. Decide whether a chat with a running job may sleep (probably not), and what the status pill says.
4. **Skills and plugins delivery** (a mount versus fetch into scratch) affects the provisioner contract, because a mount needs the module's help.
5. **Features that start runs** (`huddle`, `worker`, `computer`) call `startRun` from inside a tool. Over the split that is a Control Plane call that returns before the child run finishes. The semantics of waiting need a review of each.
6. **`core-stores` features** may use more of the stores than the manifests show. Review each before moving it.
7. **Failure behaviour.** A compute crash mid-turn: the plan says mark the turn interrupted and offer Resume from the checkpoint. That needs the last checkpoint to be the Control Plane's, which depends on risk 1.

## Order of work

Each step leaves the single-user server working and is testable alone.

1. **Seam and contract (small).** Define `RuntimeAgent`, the run request, the event frame with sequence numbers, and the run token. Add an in-process `RuntimeAgent` that wraps today's `AgentService`. No behaviour change.
2. **Control Plane clients (medium).** `RemoteCheckpointer`, artifact, comment, chat, plan and approval clients, and the thread snapshot. Run `AgentService` against them over an in-process loopback, and run the existing agent tests through it.
3. **LLM proxy and MCP gateway (medium).** The proxy with the run token, metering, and the key swap. The gateway for remote MCP.
4. **Runtime process (medium).** `apps/runtime`: a `RuntimeServer`, the tool set from `runHeadless` plus the clients, sleep and wake, heartbeat, and event replay. First deployed with the Docker provisioner (3.4).

## Estimate

| Step                         | Engineer-weeks | Main uncertainty                                 |
| ---------------------------- | -------------- | ------------------------------------------------ |
| 1. Seam and contract         | 1 to 2         | Run request contents                             |
| 2. Control Plane clients     | 4 to 5         | Checkpoint volume, `core-stores` features        |
| 3. LLM proxy and MCP gateway | 3 to 4         | OAuth providers, streaming fidelity              |
| 4. Runtime process           | 4 to 5         | Event replay, jobs across sleep, skills delivery |
| **Total for 3.3**            | **12 to 16**   |                                                  |

These are rough, for one engineer who knows the code, and exclude 3.1 and 3.2, the provisioners (3.4) and server locations (3.6).

## Decisions needed before step 1

- **Cut line:** confirm the `RunDeps.agent` boundary, with `RunCoordinator` staying in the Control Plane.
- **Checkpoints:** accept measuring checkpoint size first, and decide the write strategy from the numbers.
- **Skills and plugins:** a read-only mount, or fetch into scratch.
- **Jobs and sleep:** may a chat with a running background job sleep?
- **Features with `runs`:** keep them working in the first compute release, or limit the first release to chats without them.
