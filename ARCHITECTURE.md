# Architecture

Mempengy Work is an Electron app: a main process that runs the agent and owns the data, a window (Preact) that draws it, and code shared by both. This page is the map. Read it first, then the README of the area you are changing.

## The three processes

| Folder | Runs in | Has | Does not have |
| --- | --- | --- | --- |
| `src/main/` | Electron main process | Node, the file system, SQLite, the agent, tools | the DOM |
| `src/renderer/` | The window | the DOM, Preact, signals | Node |
| `src/shared/` | Both | pure types and logic | anything process-specific |

`src/preload/` is the only bridge. `src/themes/` holds branding, colors and all text people read.

Everything the window asks of the main process is a channel in the typed contract in `src/shared/ipc/`. In the window, `api.threads.list()` calls the channel `threads:list`, and a wrong name or argument does not compile. Everything the main process tells the windows goes through `push` in `src/main/push.ts`.

## Core and features

The **core** is what every chat needs: chats and runs, the agent loop, storage, the permission policy, windows and panes. A **feature** adds to the app without the core knowing it by name: a tool, a tab, a settings page, a model provider.

- `contrib/` holds features built on the extension API (`src/main/contrib-host/`, `src/renderer/src/contrib-host/`, `src/shared/contrib.ts`). Start with [`contrib/README.md`](contrib/README.md).
- A feature that needs more than the plain parts (the huddle: it signs documents as its agents, holds claims, extends the agent, starts runs) declares `capabilities` in its manifest (`CAPABILITIES` in `src/shared/contrib.ts`) and gives those parts as `privileged` from `setup`. The host grants a part when the manifest declares the capability it needs (`src/main/contrib-host/privileged.ts`); any feature may declare any capability, and a feature that declares one is the only kind allowed to import beyond `OPEN_TO_CONTRIB`. Boot asks `features.privileged` for the joined parts, never a feature by name.
- The core says what happened on one bus (`src/main/event-bus.ts`: `turnEnded`, `documentChanged`); a feature listens with `listen(bus)` and never needs the code that says it. A new event is one line in `AppEvents` and one `emit`.
- Side chats and workers are still core code, joined through hooks (`RunHooks`, `ThreadHooks`). `tests/architecture.test.ts` keeps those joins narrow.
- A feature can add a kind of artifact (flow diagrams, a2ui panels and html canvases do). It lists the kind in its manifest's `artifactKinds` and in `FeatureArtifactKinds` (declaration merging in `src/shared/artifact-kinds.ts`), supplies the tools, `partRules` for claims (`FeatureRuntime`), and in the window an `artifactTypes` entry (icon, noun, lazy editor, link card, header actions). The core keeps only `doc` and `office`; the test "the core does not name a kind of artifact that a feature adds" guards it. The in-app browser's main side lives in `contrib/browser/` (manager, tools, guard, the contract the tab calls). It learns about windows through `FeatureRuntime.windows` (`src/main/window-observers.ts`), asks what a page may reach through `CoreAccess.localAccess`, and gives the capture its page through `workingTabFrame`. The window side is the feature's too (`contrib/browser/window/`): the tab is a `FeatureTab` (`contrib:browser`; it asks for `create`, `forAddress`, `nativeView` to freeze under menus, `pulsesWhenActive`, `onClose`), and the chat reaches its live card, last view, tool icon and group through the chat slots `TranscriptTail`, `workedViews`, `toolIcons` and `toolGroups`; computer use fills the same slots (`wantsOf` and `approvalTitleOf` for the words on its approvals). The test "the window does not name the browser or its tools" guards it; layouts saved before are migrated in `tabs.ts`. Computer use's settings page is the feature's too: a `RendererFeature.settings` entry with `group: 'system'` puts a page among the system pages instead of under Experimental, and its rules and types live in `contrib/computer/common/rules.ts`. The effects of their tools are the generic `ui-read`, `ui-act` and `ui-access`, and a tool says in its manifest whether its result holds a view (`shows: 'window' | 'page'`, which trims old views and gives the chat a thumbnail) and whether it needs a model that can see (`needsVision`); the core asks `src/shared/tool-views.ts`, never the tool's name. Nothing from before the extractions is migrated: a fresh install is assumed. The Excel and PowerPoint codecs and deck engine live in `contrib/office/common/engine/`; the core asks them through `FileEngine` (`src/main/file-engine.ts`: blank file, text of a file, slides of a deck), which the office feature hands over as `fileEngine`. The store still keeps a `bytes` and `format` column for `office` artifacts, and `documents.ts` (reading PDF, Word, Excel and PowerPoint files from the workspace and attachments) stays core. One thing stays in the core on purpose: the chat-inline surface that `a2ui_show` draws, because transcript rows render it.
- The huddle keeps its tables in a SQLite file of its own (`contrib/huddle/server/steps.ts`), exports and imports them as JSON, and removes a deleted chat's rows itself. Nothing under `src/` names it, bar two places (see the test "the core does not name the huddle").
- The direction is one extension API for everything that is not core. New work should go through the hooks and registries, never add a feature's name to the core.

`tests/architecture.test.ts` enforces the rules: the core reaches `contrib/` only through three registry files, a feature does not import another feature, a half does not import the other half, and no files import each other in a circle.

## How a message travels

1. The composer calls `api.chat.submit(threadId, text, attachments)` (`src/renderer/src/chat-sends.ts`).
2. `src/main/ipc/chat.ts` hands it to `MessageSubmission` (`src/main/message-submission.ts`), which decides from current state whether it is taken by a feature (`takeMessage`), refused, queued, or started.
3. `RunCoordinator` (`src/main/runs.ts`, with `run-turns.ts`, `run-steering.ts` and `run-wakes.ts`) starts a turn. Feature hooks (`src/main/run-hooks.ts`) can change the model, add prompt text and notes, cap permissions and receive every event.
4. The agent (`src/main/agent/`) is built from the model provider, the profile for that model, the core tools (`src/main/core-tools.ts`) and each feature's tools. Every tool call passes the permission policy in `src/shared/policy.ts`.
5. Events go to `TranscriptStore` (`src/main/transcript-store.ts`), which saves them, and to `SessionStore` (`src/main/sessions.ts`), which folds them into the chat's state and sends a numbered delta to each window.
6. In the window, `onDelta` (`src/renderer/src/agent.ts`) applies deltas in order (fetching a fresh snapshot when one is missed) and `putState` publishes at most once per frame while text streams. Components read one chat's signal, so one chat's tokens redraw only that chat.

## Where things live

| Looking for | Go to |
| --- | --- |
| Start-up order and what depends on what | `src/main/boot/` |
| The database tables and migrations | `src/main/schema/`, `drizzle/` |
| Agent tools | `src/main/agent/tools/`, `contrib/*/server/tools.ts` |
| Model providers and per-model tuning | `src/main/agent/providers/`, `src/main/agent/profiles/` |
| Documents, comments and claims | `src/main/artifacts.ts` and the `artifact-*`, `comment-*`, `claim*` files beside it |
| Artifact types (what each kind brings) | `src/shared/artifact-types.ts`, `src/renderer/src/components/artifact-types.ts` |
| Window state | `src/renderer/src/state/` |
| Split panes and the right pane | `src/renderer/src/components/PaneWorkspace.tsx`, `rightpane/` |
| Text people read | `src/themes/pengy-default/copy/` (features keep their own `copy.ts`) |
| The huddle | `contrib/huddle/` (`server/`, `common/`, `window/`, `copy/`) |

## Rules that keep it changeable

- Pure logic stays pure. State folding, queues and policy (`src/shared/`) take values and return values, so tests need no Electron.
- Hooks change a result (`options`, `takeMessage`); events only announce. Do not make a hook do an event's job.
- A module takes the few things it uses, not the whole bag of services. Declare them as a `Pick<...>` or a small interface.
- A registry beats a chain of `if (kind === ...)`. Where a list of kinds is open to growth, add a registry.
- Heavy packages load on first use (`import()`), never into the first bundle.
- Performance is a requirement. `npm run bench` measures the paths that matter; see [CONTRIBUTING.md](CONTRIBUTING.md).

See `docs/` for the plans behind individual features.
