# Architecture

Mempengy Work is an Electron app: a main process that runs the agent and owns the data, a window (Preact) that draws it, and code shared by both. This page is the map. Read it first, then the README of the area you are changing.

## Repository layout

The repository is an npm workspace. Code lives in packages (libraries) and apps (things you run); `modules/` holds bundled admin-pluggable modules.

| Folder | What it is | May import |
| --- | --- | --- |
| `packages/shared` | Pure types and logic, the IPC contract, feature manifests (`features/<id>/`) | themes |
| `packages/themes` | Theme tokens, copy and assets | nothing |
| `packages/core` | The engine: agent, runs, stores, tools, MCP, IPC handlers | shared, themes |
| `packages/ui` | The Preact window | shared, themes |
| `packages/feature-api` | The facade features import | shared, themes, core, ui |
| `packages/features` | The features (`<id>/main.ts`, `renderer.ts`, `server/`, `window/`) | the above |
| `packages/hub-sdk` | Contracts and helpers for authenticators, provisioners, model authorizers | nothing |
| `apps/desktop` | Electron main, preload, dev tools | core, features, server |
| `apps/server` | Headless HTTP server and module loader | core, features |
| `apps/web` | Renderer entry (`index.html`, `main.tsx`) | ui, features |
| `apps/cli` | The `mempengy` command | core, features |
| `modules/*` | Bundled modules, published as `@mempengy/*` | hub-sdk only |
| `tools/` | `build` (Vite aliases), `scripts`, `evals`, `bench` | |

Imports between packages use `@mempengy/<name>/<path>`, resolved through `tsconfig.json` `paths`. `tests/package-boundaries.test.ts` enforces the table above.

## The three processes

| Folder          | Runs in               | Has                                             | Does not have             |
| --------------- | --------------------- | ----------------------------------------------- | ------------------------- |
| `packages/core/src/`     | Electron main process | Node, the file system, database adapters, the agent, tools | the DOM                   |
| `apps/web/` | The window            | the DOM, Preact, signals                        | Node                      |
| `packages/shared/src/`   | Both                  | pure types and logic                            | anything process-specific |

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
packages/features/src/<id>/
  shared.ts       the manifest and the IPC contract, read by both halves
  main.ts         the main-process half: tools, hooks, storage
  renderer.ts(x)  the window half: tabs, tool wording and views, settings
  server/         what main.ts uses
  common/         pure code both sides use
  window/         what renderer.ts uses
```

`packages/features/src/shared.ts`, `packages/features/src/main.ts` and `packages/features/src/renderer.ts` list every feature. They are the only files the core imports from `packages/features/`. [`packages/features/src/README.md`](packages/features/src/README.md) is the reference, and [`docs/write-your-first-feature.md`](docs/write-your-first-feature.md) builds one from nothing.

### What the core gives a feature

- **Main process.** `FeatureContext` (`packages/core/src/contrib-host/types.ts`): settings, a data folder, a scoped blob store (`blobs`), a database of its own (`database(migrations)`), the chat's id, mode and folder, `push` for events, and the sandbox. It hands the core what it makes as a `FeatureRuntime`: tools, run hooks, IPC handlers, `onThreadDeleted`, `onThreadForked`, `search`, `exportData`, `importData`, `sweepOrphans`, `partRules`, `windows` and `fileEngine`.
- **Window.** `RendererFeature` (`packages/ui/src/contrib-host/types.ts`): tabs (`FeatureTab`, which may be a native view), settings pages, tool wording and tool views, `artifactTypes`. The chat takes slots through `fillChatSlots` (`packages/ui/src/chat-slots.tsx`): a strip under the header, a live card under the rows, cards for approvals, tool icons, groups, and the places a turn worked in.
- **One entry point.** A feature imports from the core only through `packages/feature-api/src/` (`main.ts`, `renderer.ts`, `shared.ts`), which only re-exports, plus the design system's parts in `@/components/ui/`. The core may move anything behind it as long as those names keep working; a feature that needs another name asks for it in the same change. A feature that declares capabilities is not held to the facade yet, and shrinking what it reaches around it is the next step.
- **One bus.** The core says what happened on `packages/core/src/event-bus.ts` (`turnEnded`, `documentChanged`); a feature listens with `listen(bus)`. A new event is one line in `AppEvents` and one `emit`.
- **Capabilities.** What the core keeps to itself, a feature asks for in its manifest: `participants`, `claims`, `agent-extension`, `full-hooks`, `runs`, `core-stores` (`CAPABILITIES` in `packages/shared/src/contrib.ts`). A part that needs one is ignored without it (`packages/core/src/contrib-host/privileged.ts`). The huddle declares all of them, the kinds of artifact declare `core-stores`, and a plain tool feature declares none. Boot joins what the features give (`packages/core/src/first-party.ts`); it never asks for a feature by name.
- **Data.** Each feature has its own database, exports and imports them as JSON, and deletes a removed chat's rows itself. The core keeps only owner, kind and label on a thread. The library selects a backend for the app and its features. The local adapter uses one file per feature.

### Kinds of artifact

The core keeps `doc` and `office`. A feature lists the kinds it adds in its manifest's `artifactKinds` and in `FeatureArtifactKinds` (declaration merging, `packages/shared/src/artifact-kinds.ts`), and gives the tools and `partRules` for claims. In the window it gives an `artifactTypes` entry: icon, noun, a lazily loaded editor, the link card and the header buttons. Links to artifacts are one document block, `artifactLink`; the inline chip in a sentence is `artifactChip` (they must not share a name, or the editor drops the sentence).

### Native views and the chat

The browser page is a native `WebContentsView` laid over a slot in the window, and native views paint above HTML. So the slot reports its bounds, and a menu or a drag first freezes the view into a picture (`nativeView` on the tab, `packages/features/src/browser/window/resize-freeze.ts`). Between split panes the page stops 2 px short of the dividers, which would otherwise be covered. Computer use draws the same kind of places for the chat (`workedViews`).

### What stays in the core on purpose

- The store's `bytes` and `format` columns for `office` artifacts, and `documents.ts`, which reads PDF, Word, Excel and PowerPoint files from the workspace and attachments. The core asks the office feature's engine through `FileEngine` (`packages/core/src/file-engine.ts`).
- `docx-writer` (a Doc exports as Word).
- The chat-inline surface that `a2ui_show` draws (`packages/shared/src/a2ui.ts`, `components/a2ui/`, the `a2ui` event and transcript block): transcript rows render it, so it moves out only with a generic block that a feature draws.
- Side chats, joined through `RunHooks` and `ThreadHooks`.

### The rules, and the tests that keep them

`tests/architecture.test.ts` enforces them: the core reaches `packages/features/` only through the three registry files; a feature does not import another feature; a half does not import the other half; a feature imports from the core only through the facade `packages/feature-api/src/` (which only re-exports) and the design system's parts, unless it declares capabilities; no files import each other in a circle; and the core never names the huddle, a kind of artifact a feature adds, or the browser and computer tools. The direction is one extension API for everything that is not core. New work goes through the hooks and registries, and never adds a feature's name to the core. A fresh install is assumed: nothing from before the extractions is migrated.

## How a message travels

1. The composer calls `api.chat.submit(threadId, text, attachments)` (`packages/ui/src/chat-sends.ts`).
2. `packages/core/src/ipc/chat.ts` hands it to `MessageSubmission` (`packages/core/src/message-submission.ts`), which decides from current state whether it is taken by a feature (`takeMessage`), refused, queued, or started.
3. `RunCoordinator` (`packages/core/src/runs.ts`, with `run-turns.ts`, `run-steering.ts` and `run-wakes.ts`) starts a turn. Feature hooks (`packages/core/src/run-hooks.ts`) can change the model, add prompt text and notes, cap permissions and receive every event.
4. The agent (`packages/core/src/agent/`) is built from the model provider, the profile for that model, the core tools (`packages/core/src/core-tools.ts`) and each feature's tools. Every tool call passes the permission policy in `packages/shared/src/policy.ts`.
5. Events go to `TranscriptStore` (`packages/core/src/transcript-store.ts`), which saves them, and to `SessionStore` (`packages/core/src/sessions.ts`), which folds them into the chat's state and sends a numbered delta to each window.
6. In the window, `onDelta` (`packages/ui/src/agent.ts`) applies deltas in order (fetching a fresh snapshot when one is missed) and `putState` publishes at most once per frame while text streams. Components read one chat's signal, so one chat's tokens redraw only that chat.

## Where things live

| Looking for                               | Go to                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Start-up order and what depends on what   | `packages/core/src/boot/`                                                                                                  |
| Storage providers, contracts, and migrator | `packages/core/src/storage/` (`contracts/`, `providers/{rdbms,blob}/`, `registry.ts`)                                      |
| Core domain schemas and migrations        | `packages/core/src/domains/<domain>/` (`schema.ts`, `tables.ts`, `migrations/`)                                            |
| Agent tools                               | `packages/core/src/agent/tools/`, `packages/features/src/*/server/tools.ts`                                                              |
| Model providers and per-model tuning      | `packages/core/src/agent/providers/`, `packages/core/src/agent/profiles/`                                                           |
| Documents, comments and claims            | `packages/core/src/artifacts.ts` and the `artifact-*`, `comment-*`, `claim*` files beside it                               |
| Artifact types (what each kind brings)    | `packages/shared/src/artifact-kinds.ts`, `packages/ui/src/contrib-host/artifact-types.ts`, each feature's `artifactTypes` |
| Window state                              | `packages/ui/src/state/`                                                                                         |
| Split panes and the right pane            | `packages/ui/src/components/PaneWorkspace.tsx`, `rightpane/`                                                     |
| Text people read                          | `packages/themes/src/pengy-default/copy/` (features keep their own `copy.ts`)                                              |
| A feature                                 | `packages/features/src/<id>/`; the registries are `packages/features/src/shared.ts`, `main.ts`, `renderer.ts`                                 |
| Startup order, window show, compile cache | `packages/core/src/index.ts`, `packages/core/src/window.ts`                                                                         |

## Rules that keep it changeable

- Pure logic stays pure. State folding, queues and policy (`packages/shared/src/`) take values and return values, so tests need no Electron.
- Hooks change a result (`options`, `takeMessage`); events only announce. Do not make a hook do an event's job.
- A module takes the few things it uses, not the whole bag of services. Declare them as a `Pick<...>` or a small interface.
- A registry beats a chain of `if (kind === ...)`. Where a list of kinds is open to growth, add a registry.
- Heavy packages load on first use (`import()`), never into the first bundle.
- Performance is a requirement. `npm run bench` measures the paths that matter; see [CONTRIBUTING.md](CONTRIBUTING.md).

See `docs/` for the plans behind individual features.
