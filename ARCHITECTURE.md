# Architecture

Mempengy Work is an Electron app: a main process that runs the agent and owns the data, a window (Preact) that draws it, and code shared by both. This page is the map. Read it first, then the README of the area you are changing.

## The three processes

| Folder          | Runs in               | Has                                             | Does not have             |
| --------------- | --------------------- | ----------------------------------------------- | ------------------------- |
| `src/main/`     | Electron main process | Node, the file system, database adapters, the agent, tools | the DOM                   |
| `src/renderer/` | The window            | the DOM, Preact, signals                        | Node                      |
| `src/shared/`   | Both                  | pure types and logic                            | anything process-specific |

`src/preload/` is the only bridge. `src/themes/` holds branding, colors and all text people read.

Everything the window asks of the main process is a channel in the typed contract in `src/shared/ipc/`. In the window, `api.threads.list()` calls the channel `threads:list`, and a wrong name or argument does not compile. Everything the main process tells the windows goes through `push` in `src/main/push.ts`.

## Core and features

The **core** is what every chat needs: chats and runs, the agent loop, storage, the permission policy, windows and panes. A **feature** adds to the app without the core knowing it by name: a tool, a tab, a settings page, a kind of artifact, a model provider. Every feature lives in `contrib/<id>/`, and everything the app can do beyond the plain chat is one:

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
contrib/<id>/
  shared.ts       the manifest and the IPC contract, read by both halves
  main.ts         the main-process half: tools, hooks, storage
  renderer.ts(x)  the window half: tabs, tool wording and views, settings
  server/         what main.ts uses
  common/         pure code both sides use
  window/         what renderer.ts uses
```

`contrib/shared.ts`, `contrib/main.ts` and `contrib/renderer.ts` list every feature. They are the only files the core imports from `contrib/`. [`contrib/README.md`](contrib/README.md) is the reference, and [`docs/write-your-first-feature.md`](docs/write-your-first-feature.md) builds one from nothing.

### What the core gives a feature

- **Main process.** `FeatureContext` (`src/main/contrib-host/types.ts`): settings, a data folder, a scoped blob store (`blobs`), a database of its own (`database(migrations)`), the chat's id, mode and folder, `push` for events, and the sandbox. It hands the core what it makes as a `FeatureRuntime`: tools, run hooks, IPC handlers, `onThreadDeleted`, `onThreadForked`, `search`, `exportData`, `importData`, `sweepOrphans`, `partRules`, `windows` and `fileEngine`.
- **Window.** `RendererFeature` (`src/renderer/src/contrib-host/types.ts`): tabs (`FeatureTab`, which may be a native view), settings pages, tool wording and tool views, `artifactTypes`. The chat takes slots through `fillChatSlots` (`src/renderer/src/chat-slots.tsx`): a strip under the header, a live card under the rows, cards for approvals, tool icons, groups, and the places a turn worked in.
- **One entry point.** A feature imports from the core only through `src/feature-api/` (`main.ts`, `renderer.ts`, `shared.ts`), which only re-exports, plus the design system's parts in `@/components/ui/`. The core may move anything behind it as long as those names keep working; a feature that needs another name asks for it in the same change. A feature that declares capabilities is not held to the facade yet, and shrinking what it reaches around it is the next step.
- **One bus.** The core says what happened on `src/main/event-bus.ts` (`turnEnded`, `documentChanged`); a feature listens with `listen(bus)`. A new event is one line in `AppEvents` and one `emit`.
- **Capabilities.** What the core keeps to itself, a feature asks for in its manifest: `participants`, `claims`, `agent-extension`, `full-hooks`, `runs`, `core-stores` (`CAPABILITIES` in `src/shared/contrib.ts`). A part that needs one is ignored without it (`src/main/contrib-host/privileged.ts`). The huddle declares all of them, the kinds of artifact declare `core-stores`, and a plain tool feature declares none. Boot joins what the features give (`src/main/first-party.ts`); it never asks for a feature by name.
- **Data.** Each feature has its own database, exports and imports them as JSON, and deletes a removed chat's rows itself. The core keeps only owner, kind and label on a thread. The library selects a backend for the app and its features. The local adapter uses one file per feature.

### Kinds of artifact

The core keeps `doc` and `office`. A feature lists the kinds it adds in its manifest's `artifactKinds` and in `FeatureArtifactKinds` (declaration merging, `src/shared/artifact-kinds.ts`), and gives the tools and `partRules` for claims. In the window it gives an `artifactTypes` entry: icon, noun, a lazily loaded editor, the link card and the header buttons. Links to artifacts are one document block, `artifactLink`; the inline chip in a sentence is `artifactChip` (they must not share a name, or the editor drops the sentence).

### Native views and the chat

The browser page is a native `WebContentsView` laid over a slot in the window, and native views paint above HTML. So the slot reports its bounds, and a menu or a drag first freezes the view into a picture (`nativeView` on the tab, `contrib/browser/window/resize-freeze.ts`). Between split panes the page stops 2 px short of the dividers, which would otherwise be covered. Computer use draws the same kind of places for the chat (`workedViews`).

### What stays in the core on purpose

- The store's `bytes` and `format` columns for `office` artifacts, and `documents.ts`, which reads PDF, Word, Excel and PowerPoint files from the workspace and attachments. The core asks the office feature's engine through `FileEngine` (`src/main/file-engine.ts`).
- `docx-writer` (a Doc exports as Word).
- The chat-inline surface that `a2ui_show` draws (`src/shared/a2ui.ts`, `components/a2ui/`, the `a2ui` event and transcript block): transcript rows render it, so it moves out only with a generic block that a feature draws.
- Side chats, joined through `RunHooks` and `ThreadHooks`.

### The rules, and the tests that keep them

`tests/architecture.test.ts` enforces them: the core reaches `contrib/` only through the three registry files; a feature does not import another feature; a half does not import the other half; a feature imports from the core only through the facade `src/feature-api/` (which only re-exports) and the design system's parts, unless it declares capabilities; no files import each other in a circle; and the core never names the huddle, a kind of artifact a feature adds, or the browser and computer tools. The direction is one extension API for everything that is not core. New work goes through the hooks and registries, and never adds a feature's name to the core. A fresh install is assumed: nothing from before the extractions is migrated.

## How a message travels

1. The composer calls `api.chat.submit(threadId, text, attachments)` (`src/renderer/src/chat-sends.ts`).
2. `src/main/ipc/chat.ts` hands it to `MessageSubmission` (`src/main/message-submission.ts`), which decides from current state whether it is taken by a feature (`takeMessage`), refused, queued, or started.
3. `RunCoordinator` (`src/main/runs.ts`, with `run-turns.ts`, `run-steering.ts` and `run-wakes.ts`) starts a turn. Feature hooks (`src/main/run-hooks.ts`) can change the model, add prompt text and notes, cap permissions and receive every event.
4. The agent (`src/main/agent/`) is built from the model provider, the profile for that model, the core tools (`src/main/core-tools.ts`) and each feature's tools. Every tool call passes the permission policy in `src/shared/policy.ts`.
5. Events go to `TranscriptStore` (`src/main/transcript-store.ts`), which saves them, and to `SessionStore` (`src/main/sessions.ts`), which folds them into the chat's state and sends a numbered delta to each window.
6. In the window, `onDelta` (`src/renderer/src/agent.ts`) applies deltas in order (fetching a fresh snapshot when one is missed) and `putState` publishes at most once per frame while text streams. Components read one chat's signal, so one chat's tokens redraw only that chat.

## Where things live

| Looking for                               | Go to                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Start-up order and what depends on what   | `src/main/boot/`                                                                                                  |
| Storage providers, contracts, and migrator | `src/main/storage/` (`contracts/`, `providers/{rdbms,blob}/`, `registry.ts`)                                      |
| Core domain schemas and migrations        | `src/main/domains/<domain>/` (`schema.ts`, `tables.ts`, `migrations/`)                                            |
| Agent tools                               | `src/main/agent/tools/`, `contrib/*/server/tools.ts`                                                              |
| Model providers and per-model tuning      | `src/main/agent/providers/`, `src/main/agent/profiles/`                                                           |
| Documents, comments and claims            | `src/main/artifacts.ts` and the `artifact-*`, `comment-*`, `claim*` files beside it                               |
| Artifact types (what each kind brings)    | `src/shared/artifact-kinds.ts`, `src/renderer/src/contrib-host/artifact-types.ts`, each feature's `artifactTypes` |
| Window state                              | `src/renderer/src/state/`                                                                                         |
| Split panes and the right pane            | `src/renderer/src/components/PaneWorkspace.tsx`, `rightpane/`                                                     |
| Text people read                          | `src/themes/pengy-default/copy/` (features keep their own `copy.ts`)                                              |
| A feature                                 | `contrib/<id>/`; the registries are `contrib/shared.ts`, `main.ts`, `renderer.ts`                                 |
| Startup order, window show, compile cache | `src/main/index.ts`, `src/main/window.ts`                                                                         |

## Rules that keep it changeable

- Pure logic stays pure. State folding, queues and policy (`src/shared/`) take values and return values, so tests need no Electron.
- Hooks change a result (`options`, `takeMessage`); events only announce. Do not make a hook do an event's job.
- A module takes the few things it uses, not the whole bag of services. Declare them as a `Pick<...>` or a small interface.
- A registry beats a chain of `if (kind === ...)`. Where a list of kinds is open to growth, add a registry.
- Heavy packages load on first use (`import()`), never into the first bundle.
- Performance is a requirement. `npm run bench` measures the paths that matter; see [CONTRIBUTING.md](CONTRIBUTING.md).

See `docs/` for the plans behind individual features.
