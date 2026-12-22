# contrib/

Self-contained features. Each one lives in `contrib/<feature>/` and is compiled into the app: there is no runtime loading, so a
mistake is a type error or a failing test, not a broken install.

`scratchpad/` is the reference: a note per chat that the user and the agent both edit. It is off until switched on in
Settings → Experimental → Scratchpad. Copy it to start a new feature, or delete its three registry lines to remove it.

## Layout

```
contrib/
  shared.ts            registry: every feature's manifest
  main.ts              registry: every feature's main-process half
  renderer.ts          registry: every feature's window half
  <feature>/
    shared.ts          manifest (id, tools, tool groups) and the IPC contract. Imported by both sides.
    main.ts            MainFeature
    renderer.ts        RendererFeature
    …                  anything else: tools, storage, components, copy
```

Every part is optional. A feature with no window half has no `renderer.ts` and no line in `contrib/renderer.ts`.

## Adding a feature

1. Make `contrib/<feature>/shared.ts` with a `FeatureManifest`. The `id` is the folder name; tool names, tool groups and tab kinds
   start with it.
2. Add `main.ts` and/or `renderer.ts`.
3. Add one line to each registry you need: `contrib/shared.ts`, `contrib/main.ts`, `contrib/renderer.ts`. A test fails if a half is
   not listed.
4. Run `npm run typecheck && npm test && npm run build`.

No file under `src/` changes.

## Extension points

### Manifest (`src/shared/contrib.ts`)

| Field | What it does |
| --- | --- |
| `tools` | One entry per tool: `effect` and `chats` for the policy (`src/shared/policy.ts` explains the effects), `limits` for the loop guard and old-result clearing, `subagentRead` for read-only helpers. |
| `toolGroups` | Tools held back until the agent calls `use_tools`. A group is offered only while the feature provides its tools. |

A tool with no entry counts as `external`: it asks the user before every call. A tool or group name already taken, by the core
or another feature, stops the app at start and fails the tests.

### Main process (`src/main/contrib-host/types.ts`)

```ts
export const myFeature: MainFeature = {
  manifest,
  providers: () => [new MyProvider()],   // optional: extra ModelProviders
  profiles: [myProfile],                  // optional: asked before the name-based profiles, after `local`
  setup(context) {
    return { tools, hooks, ipc, onThreadDeleted, onThreadForked, onQuit }
  }
}
```

`setup` gets a `FeatureContext`:

- `settings.read(defaults)` / `settings.write(value)`: the feature's own JSON file. Do not add fields to the app's `Settings`.
- `dataDir()`: a folder for per-chat data, emptied by "Clear data". Export and import carry its files, so validate what you
  read: a file may come from someone else's export. Delete a chat's files in `onThreadDeleted`, copy them in `onThreadForked`.
- `chat(id)`, `resourceIdOf(id)`, `rootOf(id)`: about a chat. Ids from the window are input: check them with `chat(id)`.
- `push(contract, event, payload)`: to every window.
- `invalidateAgents()`: call after a change to which tools `tools()` returns.

What `setup` returns:

- `tools()`: read each time an agent is built. Get the chat from the call with `threadOf` (`src/main/agent/tools/tool-helpers.ts`).
- `hooks`: `FeatureHooks`. Every feature's hooks and the huddle's run together.
  - `options(threadId)`: override `model`, add `promptExtra` (keep it stable between turns, or the prompt cache is lost), or set
    `permissionCap` to run the chat under a stricter permission mode. A feature cannot loosen a chat's permission. Where two set
    one field, the earlier wins; core features come first.
  - `notes(threadId)`: lines added to the message that starts a turn.
  - `inbox(threadId)`: messages that join a run between steps.
  - `onEvent`, `onTurnEnd`.
- `ipc`: `implement(contract, handlers)`. A missing handler is a compile error.
- `onThreadDeleted(id)`, `onThreadForked(fromId, toId)`, `onQuit()`. Side chats are not forks: they share the original chat's
  data, found with `resourceIdOf`.

Anything a feature throws is logged and skipped.

### IPC

Declare the types once; no change to `src/shared/ipc.ts` or the preload.

```ts
// shared.ts
export interface MyApi { read: (threadId: string) => string }
export interface MyEvents { changed: { threadId: string } }
export const contract = defineContract<MyApi, MyEvents>(manifest.id)

// main.ts
ipc: implement(contract, { read: (threadId) => … })

// renderer side
const api = contribClient(contract)          // api.read(id): Promise<string>
onContribEvent(contract, 'changed', (e) => …) // returns unsubscribe
```

### Window (`src/renderer/src/contrib-host/types.ts`)

| Field | Slot |
| --- | --- |
| `tabs` | Right-pane tabs. `kind` is `contrib:<id>` (or `contrib:<id>.<name>`), `load` fetches the body on first open. Optional `Actions` (header buttons), `inMenu` (+ menu and empty pane), `onClose`. |
| `settings` | One page in Settings under Experimental. |
| `toolWords` | How the feature's tool calls read in the chat. |
| `start` | Runs once when the window loads. |
| `preview` | Stand-in for the main process when the interface runs in a plain browser (`npm run dev` without Electron). |

Open a tab from your own code with `openTab(threadId, { kind: 'contrib:<id>', id?, title? })`.

## Rules (enforced by `tests/architecture.test.ts`)

- `src/` imports only `contrib/shared`, `contrib/main` and `contrib/renderer`.
- A feature does not import another feature.
- `main.ts` imports nothing from the window side, `renderer.ts` and components nothing from the main side, `shared.ts` from neither.

- A feature imports from `src/` only what `OPEN_TO_CONTRIB` in that test lists. Add a module there when a feature needs it, knowing
  that core changes then have to keep it working.

The `any`, theme-colour, brand-name and literal-text tests cover `contrib/` too. Keep a feature's strings in its own `copy.ts`, and
take the app's name from `theme.brand`.

## What is not covered

There are no slots in the composer, the chat toolbar or the transcript, no feature tables in the database, and no way for a feature
to create chats. Add a seam when a feature needs one.

The huddle and side chats are still core code for that reason: both keep database tables, create chats and draw in the transcript.
The huddle's main-process wiring is in one module, `src/main/huddle/feature.ts`.
