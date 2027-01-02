# Architecture

Mempengy Work is an Electron app: a main process that runs the agent and owns the data, a window (React) that draws it, and code shared by both. This page is the map. Read it first, then the README of the area you are changing.

## Repository layout

The repository is an npm workspace. Code lives in packages (libraries) and apps (things you run); `modules/` holds bundled admin-pluggable modules.

| Folder                 | What it is                                                                   | May import               |
| ---------------------- | ---------------------------------------------------------------------------- | ------------------------ |
| `packages/shared`      | Pure types and logic, the IPC contract, feature manifests (`features/<id>/`) | themes                   |
| `packages/themes`      | Theme tokens, copy and assets                                                | nothing                  |
| `packages/core`        | The engine: agent, runs, stores, tools, MCP, IPC handlers                    | shared, themes           |
| `packages/ui`          | The React window                                                             | shared, themes           |
| `packages/feature-api` | The facade features import                                                   | shared, themes, core, ui |
| `packages/features`    | The features (`<id>/main.ts`, `renderer.ts`, `server/`, `window/`)           | the above                |
| `packages/hub-sdk`     | Contracts and helpers for authenticators, provisioners, model authorizers    | nothing                  |
| `apps/desktop`         | Electron main, preload, dev tools                                            | core, features, server   |
| `apps/server`          | Headless HTTP server and module loader                                       | core, features           |
| `apps/web`             | Renderer entry (`index.html`, `main.tsx`)                                    | ui, features             |
| `apps/cli`             | The `mempengy` command                                                       | core, features           |
| `modules/*`            | Bundled modules, published as `@mempengy/*`                                  | hub-sdk only             |
| `tools/`               | `build` (Vite aliases), `scripts`, `evals`, `bench`                          |                          |

Imports between packages use `@mempengy/<name>/<path>`, resolved through `tsconfig.json` `paths`. `tests/package-boundaries.test.ts` enforces the table above.

## The three processes

| Folder                 | Runs in               | Has                                                        | Does not have             |
| ---------------------- | --------------------- | ---------------------------------------------------------- | ------------------------- |
| `packages/core/src/`   | Electron main process | Node, the file system, database adapters, the agent, tools | the DOM                   |
| `apps/web/`            | The window            | the DOM, React, signals                                    | Node                      |
| `packages/shared/src/` | Both                  | pure types and logic                                       | anything process-specific |

`apps/desktop/src/preload/` is the only bridge. `packages/themes/src/` holds branding, colors and all text people read.

Everything the window asks of the main process is a channel in the typed contract in `packages/shared/src/ipc/`. In the window, `api.threads.list()` calls the channel `threads:list`, and a wrong name or argument does not compile. Everything the main process tells the windows goes through `push` in `packages/core/src/push.ts`.

## Core and features

The **core** is what every chat needs: chats and runs, the agent loop, storage, the permission policy, windows and panes. A **feature** adds to the app without the core knowing it by name: a tool, a tab, a settings page, a kind of artifact, a model provider. Every feature lives in `packages/features/src/<id>/`, and everything the app can do beyond the plain chat is one:

| Feature                   | What it is                                                | Read it for                                             |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| `scratchpad`, `meeting`   | Small examples: a note per chat, a tool with its own card | The smallest working features                           |
| `git`, `lsp`, `codegraph` | Tools for code chats                                      | Tools that start programs                               |
| `worker`                  | Background workers in their own folders                   | A feature with its own database and a tool group        |
| `huddle`                  | Several expert agents in one chat                         | Capabilities, run hooks, a database of its own          |
| `flow`, `a2ui`, `html`    | Kinds of artifact (diagrams, panels, canvases)            | Adding a kind of artifact                               |
| `office`                  | Excel and PowerPoint files                                | An artifact kind with files, and `FileEngine`           |
| `browser`                 | The in-app browser                                        | A tab that is a native view, and the chat's live card   |
| `computer`                | Computer use                                              | Permission effects, a settings page, an agent extension |

### The shape of a feature

```
packages/shared/src/features/<id>/
  shared.ts       the manifest and the IPC contract, read by both halves
  copy.ts         the words people read
  common/         pure code both sides use

packages/features/src/<id>/
  main.ts         the main-process half: tools, hooks, storage
  renderer.ts(x)  the window half: tabs, tool wording and views, settings
  data/           tables, migrations, operation table and database implementation
  server/         what main.ts uses
  window/         what renderer.ts uses
```

`packages/shared/src/features/registry.ts`, `packages/features/src/main.ts` and `packages/features/src/renderer.ts` list every feature. They are the only files the core imports from `packages/features/`. [`packages/features/README.md`](packages/features/README.md) is the reference, and [`docs/write-your-first-feature.md`](docs/write-your-first-feature.md) builds one from nothing.

### What the core gives a feature

- **Main process.** `FeatureContext` (`packages/core/src/contrib-host/types.ts`): settings, a data folder, a scoped blob store (`blobs`), a database of its own (`database(migrations)`), the chat's id, mode and folder, `push` for events, and the sandbox. `setup` runs once for each user ([docs/user-scopes.md](docs/user-scopes.md)) and hands the core what it makes as a `FeatureRuntime`: tools, run hooks, IPC handlers, `onThreadDeleted`, `onThreadForked`, `search`, `exportData`, `importData`, `sweepOrphans`, `windows`, `isBusy` and `onQuit`. `partRules`, `fileEngines` and `providers` are code with no state and go on the `MainFeature` itself.
- **Window.** `RendererFeature` (`packages/ui/src/contrib-host/types.ts`): tabs (`FeatureTab`, which may be a native view), settings pages, tool wording and tool views, `artifactTypes`. The chat takes slots through `fillChatSlots` (`packages/ui/src/chat-slots.tsx`): a strip under the header, a live card under the rows, cards for approvals, tool icons, groups, and the places a turn worked in.
- **One entry point.** A feature imports from the core only through `packages/feature-api/src/` (`main.ts`, `renderer.ts`, `shared.ts`), which only re-exports, plus the design system's parts in `@/components/ui/`. The core may move anything behind it as long as those names keep working; a feature that needs another name asks for it in the same change.
- **One bus.** The core says what happened on `packages/core/src/event-bus.ts` (`turnEnded`, `documentChanged`); a feature listens with `listen(bus)`. A new event is one line in `AppEvents` and one `emit`.
- **Capabilities.** What the core keeps to itself, a feature asks for in its manifest: `participants`, `claims`, `agent-extension`, `full-hooks`, `runs`, `core-stores` (`CAPABILITIES` in `packages/shared/src/contrib.ts`). A part that needs one is ignored without it (`packages/core/src/contrib-host/privileged.ts`). The huddle declares all of them, the kinds of artifact declare `core-stores`, and a plain tool feature declares none. Boot joins what the features give (`packages/core/src/first-party.ts`); it never asks for a feature by name.
- **Data.** Each feature has its own database, exports and imports them as JSON, and deletes a removed chat's rows itself. The core keeps only owner, kind and label on a thread. The library selects a backend for the app and its features. The local adapter uses one file per feature.

### Kinds of artifact

The core keeps `doc` and `office`. A feature lists the kinds it adds in its manifest's `artifactKinds` and in `FeatureArtifactKinds` (declaration merging, `packages/shared/src/artifact-kinds.ts`), and gives the tools and `partRules` for claims. In the window it gives an `artifactTypes` entry: icon, noun, a lazily loaded editor, the link card and the header buttons. Links to artifacts are one document block, `artifactLink`; the inline chip in a sentence is `artifactChip` (they must not share a name, or the editor drops the sentence).

### Native views and the chat

The browser page is a native `WebContentsView` laid over a slot in the window, and native views paint above HTML. So the slot reports its bounds, and a menu or a drag first freezes the view into a picture (`nativeView` on the tab, `packages/features/src/browser/window/resize-freeze.ts`). Between split panes the page stops 2 px short of the dividers, which would otherwise be covered. Computer use draws the same kind of places for the chat (`workedViews`).

### What stays in the core on purpose

- The store's `bytes` and `format` columns for `office` artifacts, and `agent/documents/documents.ts`, which reads PDF, Word, Excel and PowerPoint files from the workspace and attachments. The core asks the office feature's engine through `FileEngine` (`packages/core/src/file-engine.ts`).
- `docx-writer` (a Doc exports as Word).
- The chat-inline surface that `a2ui_show` draws (`packages/shared/src/a2ui.ts`, `components/a2ui/`, the `a2ui` event and transcript block): transcript rows render it, so it moves out only with a generic block that a feature draws.
- Side chats, joined through `RunHooks` and `ThreadHooks`.

### The rules, and the tests that keep them

`tests/architecture.test.ts` enforces them: the core reaches `packages/features/` only through the three registry files; a feature does not import another feature; a half does not import the other half; a feature imports from the core only through the facade `packages/feature-api/src/` (which only re-exports) and the design system's parts; no files import each other in a circle; and the core never names the huddle, a kind of artifact a feature adds, or the browser and computer tools. The direction is one extension API for everything that is not core. New work goes through the hooks and registries, and never adds a feature's name to the core. A fresh install is assumed: nothing from before the extractions is migrated.

## How a message travels

1. The composer calls `api.chat.submit(threadId, text, attachments)` (`packages/ui/src/chat-sends.ts`).
2. `packages/core/src/ipc/chat.ts` hands it to `MessageSubmission` (`packages/core/src/message-submission.ts`), which decides from current state whether it is taken by a feature (`takeMessage`), refused, queued, or started.
3. `RunCoordinator` (`packages/core/src/runs.ts`, with `run-turns.ts`, `run-steering.ts` and `run-wakes.ts`) starts a turn. Feature hooks (`packages/core/src/run-hooks.ts`) can change the model, add prompt text and notes, cap permissions and receive every event.
4. The agent (`packages/core/src/agent/`) is built from the model provider, the profile for that model, the core tools (`packages/core/src/core-tools.ts`) and each feature's tools. Every tool call passes the permission policy in `packages/shared/src/policy.ts`.
5. Events go to `TranscriptStore` (`packages/core/src/transcript-store.ts`), which saves them, and to `SessionStore` (`packages/core/src/sessions.ts`), which folds them into the chat's state and sends a numbered delta to each window.
6. In the window, `onDelta` (`packages/ui/src/agent.ts`) applies deltas in order (fetching a fresh snapshot when one is missed) and `putState` publishes at most once per frame while text streams. Components read one chat's signal, so one chat's tokens redraw only that chat.

## Where things live

| Looking for                                | Go to                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Start-up order and what depends on what    | `packages/core/src/boot/`                                                                                                 |
| Storage providers, contracts, and migrator | `packages/core/src/storage/` (`contracts/`, `providers/{rdbms,blob}/`, `registry.ts`)                                     |
| Core domain schemas and migrations         | `packages/core/src/domains/<domain>/` (`schema.ts`, `tables.ts`, `migrations/`)                                           |
| Agent tools                                | `packages/core/src/agent/tools/`, `packages/features/src/*/server/tools.ts`                                               |
| Model providers and per-model tuning       | `packages/core/src/agent/providers/`, `packages/core/src/agent/profiles/`                                                 |
| Documents, comments and claims             | `packages/core/src/artifacts.ts` and the `artifact-*`, `comment-*`, `claim*` files beside it                              |
| Artifact types (what each kind brings)     | `packages/shared/src/artifact-kinds.ts`, `packages/ui/src/contrib-host/artifact-types.ts`, each feature's `artifactTypes` |
| Window state                               | `packages/ui/src/state/`                                                                                                  |
| Split panes and the right pane             | `packages/ui/src/components/PaneWorkspace.tsx`, `rightpane/`                                                              |
| Text people read                           | `packages/themes/src/pengy-default/copy/` (features keep their own `copy.ts`)                                             |
| A feature                                  | `packages/shared/src/features/<id>/` & `packages/features/src/<id>/`; registries are `packages/shared/src/features/registry.ts`, `packages/features/src/main.ts`, `packages/features/src/renderer.ts` |
| Startup order, window show, compile cache  | `apps/desktop/src/index.ts`, `packages/core/src/window.ts`                                                                |
| Container control plane & user runtime     | `packages/core/src/container/` (`control/`, `runtime/`, `protocol.ts`, `placement.ts`)                                    |

## Servers, containers and places

The same code runs as Desktop (local SQLite + local `Workspace`) or as a Hub control plane with a disposable per-user container that runs the agent loop. Admins read [docs/provisioning-guide.md](docs/provisioning-guide.md) and [docs/container-contract.md](docs/container-contract.md); this section is for people changing the code.

- **The seam is the `Workspace` interface** (`packages/core/src/workspace/`). Every tool reaches files, commands, search, jobs, git and the file tree through its ten families (`exec`, `files`, `search`, `jobs`, `panel`, `context`, `snapshots`, `tracker`, `git`, `tree`). `local.ts` runs in process (both on Desktop and inside each user's container). A tool never imports `node:fs` directly or depends on the sandbox implementation.
- **Server entrypoints live in `apps/server/src/`**: `index.ts` dispatches `container-control.ts` (the control plane), `container-role.ts` (the per-user agent container), `outgoing-proxy.ts` (egress proxy), and `doctor.ts` (preflight checks); `provisioners.ts`, `hub/` (Hub config, sign-in, identity attributes, storage backing), and `state/` (shared sessions, event bus, keys). Presets (`docker`, `kubernetes`) live in `roles.ts`.
- **Container control plane & runtime** live in `packages/core/src/container/`: `control/` owns leases (`leases.ts`), container hub & peer forwarding (`hub.ts`, `peers.ts`), the secret-holding gateway (`gateway.ts`, `git.ts`), per-request user control (`user-control.ts`), OAuth states (`oauth-states.ts`), and port tunnels (`tunnels.ts`); `runtime/` runs the user's agent container (`container.ts`, `host.ts`) and dials out to the control plane over WebSocket (`protocol.ts`, `placement.ts`). `tests/container-imports.test.ts` walks transitive imports from `apps/server/src/container-role.ts` to guarantee containers never pull in storage providers, domains, ciphers, or secrets.
- **Starting containers**: built-in provisioners live in `modules/provisioner-{process,docker,kubernetes}/`, shared provisioning types/locations/mounts live in `packages/core/src/provisioning/`, and pluggable third-party provisioners implement `@mempengy/hub-sdk/provisioner` loaded via `apps/server/src/provisioners.ts` + `provisioner-adapter.ts`. Single-replica servers can run on SQLite and local `file://` blobs; multi-replica HA requires PostgreSQL and `s3://` blobs. The container control plane acquires a per-user database lease and holds its row while starting external resources. Release names the owner and the lease's container ID, so delayed cleanup cannot remove a replacement. The Kubernetes provisioner uses a stable per-user pod name and waits for an existing pod to terminate before starting its replacement.
- **Outputs & fresh containers**: `outputs-sync.ts` and `agent/outputs-guard.ts` turn `outputs/` files into artifacts and hold the fresh-computer note (`freshComputerGuard`, wired in `agent/agent-factory.ts`). These are middleware and tools, not special cases in the loop.
- **Git credentials** never reach a computer: `git-egress/` (proxy, CA, tunnel over the channel, policy, `push-refs.ts`), `git-credentials.ts` (storage), the `credential_access` tool in `agent/tools/`.
- **Runs survive a lost server or container** through container leases (`container/control/leases.ts`), `run-leases.ts` / fenced writes in the stores, and `cluster/` (several servers on Postgres). A write on behalf of a run carries the epoch; do not add a store write that skips the fence.
- **Sandbox** engines (`sandbox/`: Seatbelt, bubblewrap, container) sit behind `SandboxProvider`; add an engine there, not in a tool.
- **Kept data** is reached through asynchronous operations (`packages/core/src/data/`) so that a user's container calls the control plane over the wire using the same interface Desktop calls in process: usage, claims, comments, chats, transcripts, projects, artifacts (documents, files, their blocks and versions), attachments and each feature's own data. A save of an artifact says which state it was made from and is refused when that has moved on, so the loop works it out again. The agent's saved graph state is there too: a step is saved before the next begins (`durability: 'sync'`), each message is a row of its own (`lg_messages`) that the checkpoints and writes name by its hash, so a save sends only new messages, and a chat's state is loaded when asked for and let go when idle. Rows written before that hold their messages themselves and are read as they are. What is asked about every user at once, such as the runs to recover at start, is the control plane's (`data/database/control-plane.ts`) and no operation. The loop answers its synchronous questions about chats from a directory in `ThreadStore`, filled by the operations and kept current by the data side's change notices. A feature that keeps data declares a data half in `packages/features/src/<id>/data/` with its own operation table, reached through `context.dataClient`; its names carry the feature's id, so the tables of all features fit beside the core's. A dispatcher checks each request against the table and runs it as the owner the connection names, never one the request names. `npm run test:loopback` sends everything through it. `tests/data-boundary.test.ts` forbids the database anywhere but the data implementations and the control plane. An operation checks that a chat or artifact it hangs a row on is the caller's, because such rows have no owner of their own.
- **Secrets stay out of containers**: model keys, BYOK keys, connector tokens and git tokens are never sent to a container. Container credentials and join codes go in environment variables, never command lines; only their hashes are stored.

Desktop reaches a server as a **place**: the window calls `places:invoke`, the main process (`packages/core/src/remote/`) sends the same channel to `POST /api/rpc` and relays events from `/api/events`, with identifiers wrapped per place. When a Desktop user opts in for a cloud, `RemoteClientBridge` opens `/api/client-bridge` so features in the user's container can call Desktop-hosted capabilities (via `context.clientBridge` and `FeatureRuntime.clientBridge`) without the core naming any feature. See [docs/desktop-cloud-integration.md](docs/desktop-cloud-integration.md).

## Changing things properly

Pick the row, put the change where the row says, and run the test named. Do not add a flag or a special case in a place the table does not name; if nothing fits, extend the seam and say so in the commit.

| To do this                                        | Change                                                                                                                                                                                                        | Guardrail                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Add a feature (tool, tab, artifact kind, setting) | `packages/features/src/<id>/` and its manifest; see [docs/write-your-first-feature.md](docs/write-your-first-feature.md)                                                                                      | `architecture`, `feature-names`, `feature-removal`  |
| Add an agent tool that touches files or commands  | Build it on the `Workspace` families; add an op to `workspace/ops.ts` only if no family fits (types force the compute side)                                                                                   | `workspace-boundary`                                |
| Change what a model sees or does in every chat    | Middleware in `packages/core/src/agent/`, wired in `agent/agent-factory.ts` (see `unsaved-work-guard.ts` for the shape)                                                                                       | unit tests beside it                                |
| Add a way to start computers                      | Implement `@mempengy/hub-sdk/provisioner` as a module (`compute.provisioner: module`, loaded by `loadProvisioner` in `apps/server/src/provisioners.ts`) or a built-in package in `modules/provisioner-*`; document in the provisioning guide | `pluggable-provisioner`, `hub-compute-config`, `provision-locations` |
| Add a sign-in method or a model rule              | A module in `modules/` against `packages/hub-sdk` (`authenticator`, `model-authorizer`), loaded by name from the Hub config                                                                                   | `package-boundaries`, the SDK conformance checks    |
| Add a store, a table or a column                  | A domain under `packages/core/src/domains/<domain>/` with a migration; tables that belong to a person go in the ownership map; list new tables in `transfer.test.ts` `NOT_EXPORTED` if they are not exported  | `database-boundary`, `transfer`, row-security tests |
| Read or write kept data from the loop             | A method on a family in `packages/core/src/data/types.ts`, its entry in `operations.ts` and its queries in `data/database/`. Arguments are plain values; what must be atomic is one method                    | `data-boundary`, `data-contract`                    |
| Keep data for a feature                           | Its data half, `packages/features/src/<id>/data/`: tables, migrations, an operation table and the implementation                                                                                              | `data-boundary`, `feature-data-contract`            |
| Write on behalf of a run                          | Through the run's fenced store write (`run-leases.ts`, `fenced()`); never a raw write                                                                                                                         | `run-leases`, `run-failover`                        |
| Add a server setting for admins                   | `apps/server/src/hub/config.ts` (validate, default, document the key in the provisioning guide)                                                                                                               | `hub-compute-config`                                |
| Change text people read                           | `packages/themes/src/pengy-default/copy/` (features keep their own `copy.ts`)                                                                                                                                 | `copy`, `fresh-words`, `feature-copy`               |
| Add an interactive UI surface                     | Reuse `packages/ui/src/components/ui/` (`Menu`, `Modal`, `Tip`) with motion                                                                                                                                   | review                                              |
| Add an event the window shows                     | `packages/shared/src/events.ts`, the normalizer in `agent/streaming/stream-normalizer.ts`, a signal in `packages/ui/src/tool-drafts.ts` or `agent.ts`; decide whether `session-events.ts` saves it            | event and renderer tests                            |

Rules that are easy to break:

- The core never names a feature (no `git_*` tool names, no feature words in core event names): `tests/feature-names.test.ts`.
- Spell words out (`message`, not `msg`; `config`, not `cfg`), no `any`, no `data` identifiers, booleans start with `is`/`has`/`can`/`should`, braces on every block: `tests/short-names.test.ts`, `tests/no-any.test.ts`, [CLAUDE.md](CLAUDE.md).
- A package imports only along the table in "Repository layout": `tests/package-boundaries.test.ts`. A user container must not load control-plane, storage, or secret code: `tests/container-imports.test.ts`.
- A file over the lint line limit is split by moving a cohesive piece out, not by trimming comments.
- A fix that works around the seam (a path check in the loop, a special case for one provisioner in a tool, a secret passed through the channel) is a bug in the design. Fix the seam.

## Rules that keep it changeable

- Pure logic stays pure. State folding, queues and policy (`packages/shared/src/`) take values and return values, so tests need no Electron.
- Hooks change a result (`options`, `takeMessage`); events only announce. Do not make a hook do an event's job.
- A module takes the few things it uses, not the whole bag of services. Declare them as a `Pick<...>` or a small interface.
- A registry beats a chain of `if (kind === ...)`. Where a list of kinds is open to growth, add a registry.
- Heavy packages load on first use (`import()`), never into the first bundle.
- Performance is a requirement. `npm run bench` measures the paths that matter; see [CONTRIBUTING.md](CONTRIBUTING.md).

The documents behind each area are indexed in [docs/README.md](docs/README.md).
