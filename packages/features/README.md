# Adding features in `packages/features/`

A feature adds something to the app without changing `packages/core/`: a tool for the agent, a tab, a
settings page, a model provider. Use it for what the app can do without. Code the app depends on belongs in `packages/core/` or `packages/ui/`.

Features are compiled into the app. There is no runtime loading, so most mistakes are a type error or a failing test.

New here? [Write your first feature](../../docs/write-your-first-feature.md) builds one from an empty folder, with a database, a tool, a card in the chat, a tab and a test. This page is the reference. Every built-in capability of the app beyond the plain chat (the browser, computer use, the huddle, Office files, diagrams, git) is a feature in this folder, so each is also an example.

- [Quick start](#quick-start): build a small feature, start to finish
- [Choosing an extension point](#choosing-an-extension-point)
- [Manifest](#manifest), [main process](#main-process), [IPC](#ipc), [window](#window)
- [Storing data](#storing-data)
- [Rules](#rules) and [troubleshooting](#troubleshooting)
- [What is not covered](#what-is-not-covered)

`scratchpad/` is the full reference: a note per chat that the user and the agent both edit, with storage, a settings switch, a tab, a
tool group and hooks. It is off until switched on in Settings → Experimental → Scratchpad.

`meeting/` is the example of a [tool view](#tool-views): the agent compares working hours across time zones, and the chat shows them as a
card.

## Layout

```
packages/shared/src/features/
  registry.ts          registry: every feature's manifest and IPC contract
  <feature>/
    shared.ts          the manifest and the IPC contract, imported by both halves
    copy.ts            the words people read
    common/            pure code both halves use

packages/features/src/
  main.ts              registry: every feature's main-process half
  renderer.ts          registry: every feature's window half
  <feature>/
    main.ts            a MainFeature: tools, hooks, storage, providers
    renderer.ts        a RendererFeature: tabs, settings page, tool wording
    data/              tables, migrations, operation table and database implementation
    server/            what main.ts uses (larger features)
    window/            what renderer.ts uses
```

A small feature keeps its files beside `main.ts`. Split into `server/`, `common/` and `window/` when it grows, as `flow`, `browser`, `computer` and `huddle` have.

The main process has Node and the file system but no DOM. The window has the DOM but no Node. That is why a feature has two halves,
which talk over [IPC](#ipc). Leave out the half you do not need.

## Quick start

This builds `dice`: the agent can roll dice, and a tab lists the chat's rolls.

### 1. Describe it

The `id` is the folder's name. Every tool is named `<id>_…`.

```ts
// packages/shared/src/features/dice/shared.ts
import { defineContract, type FeatureManifest } from '../../contrib';

export interface DiceApi {
  list: (threadId: string) => number[];
}

export interface DiceEvents {
  rolled: { threadId: string; value: number };
}

export const diceContract = defineContract<DiceApi, DiceEvents>('dice', {
  placement: { list: 'container' },
  scoped: { list: [0] },
  chats: { list: [0] }
});

export const dice: FeatureManifest = {
  id: 'dice',
  ipc: diceContract,
  tools: {
    dice_roll: { effect: 'internal', limits: { repeat: 'free' } }
  }
};
```

### 2. Write the main half

```ts
// packages/features/src/dice/main.ts
import { tool } from 'langchain';
import { z } from 'zod';
import { implement, safe, threadOf, type MainFeature } from '@mempengy/feature-api/main';
import { dice, diceContract } from '@mempengy/shared/features/dice/shared';

export const diceMain: MainFeature = {
  manifest: dice,
  setup(context) {
    const rolls = new Map<string, number[]>();
    const roll = tool(
      safe(({ sides }: { sides: number }, config) => {
        const threadId = threadOf(config, context.resourceIdOf);
        const value = 1 + Math.floor(Math.random() * sides);
        rolls.set(threadId, [...(rolls.get(threadId) ?? []), value]);
        context.push(diceContract, 'rolled', { threadId, value });
        return `Rolled ${value}.`;
      }),
      {
        name: 'dice_roll',
        description: 'Roll one die and return the number.',
        schema: z.object({ sides: z.number().int().min(2).max(1000).describe('How many sides the die has.') })
      }
    );
    return {
      tools: () => [roll],
      ipc: implement(diceContract, {
        list: (threadId) => (context.chat(threadId) ? (rolls.get(context.resourceIdOf(threadId)) ?? []) : [])
      }),
      onThreadDeleted: (threadId) => void rolls.delete(threadId)
    };
  }
};
```

The rolls are lost when the app quits. See [storing data](#storing-data) to keep them.

### 3. Write the window half

Text people read goes in the feature's own `copy.ts`.

```ts
// packages/shared/src/features/dice/copy.ts
export const copy = {
  title: 'Dice',
  empty: 'No rolls in this chat yet.',
  rolled: ['Rolled a die', 'Rolling a die']
} as const;
```

```tsx
// packages/features/src/dice/DiceTab.tsx
import { useEffect, useState } from 'react';
import { contribClient, onContribEvent, type BodyProps, type ContribTab } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/dice/copy';
import { diceContract } from '@mempengy/shared/features/dice/shared';

const api = contribClient(diceContract);

export default function DiceTab({ threadId }: BodyProps<ContribTab>) {
  const [rolls, setRolls] = useState<number[]>([]);

  useEffect(() => {
    if (!threadId) return setRolls([]);
    let current = true;
    const load = () => void api.list(threadId).then((list) => current && setRolls(list ?? []));
    load();
    const off = onContribEvent(diceContract, 'rolled', load);
    return () => {
      current = false;
      off();
    };
  }, [threadId]);

  return <div className="p-4 text-[13px]">{rolls.length ? rolls.join(', ') : copy.empty}</div>;
}
```

```ts
// packages/features/src/dice/renderer.ts
import { Dices } from 'lucide-react';
import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/dice/copy';
import { dice } from '@mempengy/shared/features/dice/shared';

export const diceRenderer: RendererFeature = {
  manifest: dice,
  tabs: [
    {
      kind: 'contrib:dice',
      meta: () => ({ icon: Dices, fallback: copy.title }),
      label: () => copy.title,
      busy: (_, run) => run.toolRunning('dice_'),
      load: () => import('./DiceTab'),
      inMenu: () => true
    }
  ],
  toolWords: { dice_roll: [...copy.rolled] },
  preview: { list: () => [4, 2, 6] }
};
```

### 4. Register it

Add the feature to the list in each registry it has a half for:

| File                                        | Add                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `packages/shared/src/features/registry.ts`  | `import { dice } from './dice/shared'` and `dice` in `manifests` (`contracts` is derived automatically) |
| `packages/features/src/main.ts`             | `import { diceMain } from './dice/main'`, and `diceMain` in `mainFeatures`                            |
| `packages/features/src/renderer.ts`         | `import { diceRenderer } from './dice/renderer'`, and `diceRenderer` in `rendererFeatures`            |

### 5. Check it

```bash
npm run typecheck && npm test && npm run build
```

Then `npm run dev`, ask the agent to roll a die, and open the Dice tab from the + menu of the side pane.

To remove a feature, delete its folder and its registry lines.

### Testing a feature

`tests/main/contrib.test.ts` shows how to run a feature without Electron: `createFeatureHost([myFeature], fakeDeps().deps)` sets it up
with temporary folders, and the test calls its tools, handlers and hooks directly. Put yours in `tests/main/<feature>.test.ts`.

## Choosing an extension point

| You want to…                                                 | Use                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Give the agent a new ability                                 | [`tools`](#tools) and a manifest entry                                             |
| Keep rarely used tools out of the agent's way                | [`toolGroups`](#tool-groups)                                                       |
| Tell the agent something when a turn starts                  | [`hooks.notes`](#hooks)                                                            |
| Send the agent a message while it works                      | [`hooks.inbox`](#hooks)                                                            |
| Change the model, extend the prompt, or make a chat stricter | [`hooks.options`](#hooks)                                                          |
| React to what happens in a run                               | [`hooks.onEvent`, `hooks.onTurnEnd`](#hooks)                                       |
| Show something beside the chat                               | [`tabs`](#tabs)                                                                    |
| Draw a tool's result in the chat                             | [`toolViews`](#tool-views)                                                         |
| Let the user configure the feature                           | [`settings`](#settings-page) in the window, `context.settings` in the main process |
| Call the main process from the window, or push to it         | [IPC](#ipc)                                                                        |
| Connect another model service                                | [`providers`](#providers)                                                          |
| Tune how the agent works with a model                        | [`profiles`](#profiles)                                                            |

## Manifest

Defined in `packages/shared/src/contrib.ts`.

### Tool entries

Each tool the feature provides needs an entry in `tools`:

| Field               | Meaning                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `effect`            | What the tool can do, which decides when the user is asked.                                                                |
| `chats`             | `['work']` or `['code']` to offer it in one kind of chat. Leave out for both.                                              |
| `subagentRead`      | `true` if helpers that only read may use it.                                                                               |
| `view`              | `true` if the window draws a component for it. See [tool views](#tool-views).                                              |
| `limits.repeat`     | `'guard'` if the same call with the same result again and again means the agent is stuck, `'free'` if repeating is normal. |
| `limits.changes`    | `true` if a successful call makes earlier results out of date.                                                             |
| `limits.rereadable` | `true` if the result can be fetched again, so an old one may be dropped to save room.                                      |

Pick the effect that matches the most the tool can do. These are the ones a feature is likely to need; the full table is `MATRIX` in
`packages/shared/src/policy.ts`.

| Effect            | For                               | Ask first | Auto-approve edits             | Auto-approve everything | Plan mode               |
| ----------------- | --------------------------------- | --------- | ------------------------------ | ----------------------- | ----------------------- |
| `read`            | looking at the workspace          | runs      | runs                           | runs                    | runs                    |
| `internal`        | content the app itself keeps      | runs      | runs                           | runs                    | runs                    |
| `web`             | reading the internet              | runs      | runs                           | runs                    | runs                    |
| `workspace-write` | writing files in the workspace    | asks      | runs, asks for sensitive files | runs                    | refused                 |
| `persist`         | saving something beyond this chat | asks      | asks                           | runs                    | runs as the mode allows |
| `external`        | anything whose effect is unknown  | asks      | asks                           | runs                    | asks                    |
| `spend`           | work that costs the user money    | asks      | asks                           | asks                    | refused                 |

The effect is a promise, not a sandbox: a tool runs in the main process with full access. A tool without an entry counts as
`external`. Names taken by the core or another feature stop the app at start and fail the tests.

### Tool groups

Tools in a group are held back until the agent calls `use_tools`, so they cost almost nothing in chats that never need
them. Every chat starts without a feature's groups.

```ts
toolGroups: {
  dice: { summary: 'dice for games and random choices', tools: ['dice_roll'], guide: 'Roll once per decision.' }
}
```

The agent sees `summary` when deciding whether to load the group, and `guide` once it has. A group's name is the feature's id or starts
with `<id>_`, and its tools must be in `tools`.

## Main process

Defined in `packages/core/src/contrib-host/types.ts`. `setup` runs once, before the window can call anything. Everything is optional.

```ts
export const myFeature: MainFeature = {
  manifest,
  providers: () => [],
  profiles: [],
  setup(context) {
    return { tools, hooks, ipc, onThreadDeleted, onThreadForked, onQuit };
  }
};
```

An error in `setup` or in what it returns is logged as `[contrib] <id>: …` and the feature is skipped for that call. An IPC handler's
error goes to the caller instead. `providers()` runs earlier and is not protected: an error there stops the app from starting.

### Context

| Member                                             | Use                                                                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.read(defaults)`, `settings.write(value)` | The feature's own settings file. `write` replaces it whole.                                                                                    |
| `dataDir()`                                        | The folder for what belongs to chats. See [storing data](#storing-data).                                                                       |
| `chat(id)`                                         | The chat's id, mode and title, or undefined. Check every id that comes from the window with it.                                                |
| `resourceIdOf(id)`                                 | The chat that owns the data. Side chats and helpers share their parent's, so store under this id.                                              |
| `rootOf(id)`                                       | The folder the chat works in, or null.                                                                                                         |
| `push(contract, event, payload)`                   | Sends an event to every window.                                                                                                                |
| `spawnIsolated(cwd, command)`                      | Starts a program with stdin and stdout open, in the sandbox that shell commands use but with no network. `lsp/` runs language servers with it. |
| `astGrep()`                                        | The app's structural code search, or null when it does not work on this machine.                                                               |
| `invalidateAgents()`                               | Call after `tools()` would return something different, so the next run picks it up.                                                            |

### Tools

`tools()` returns LangChain tools and is read each time an agent is built. Return `[]` while the feature is switched off.

Wrap each handler in `safe`, so an error becomes a message the agent can act on instead of ending the run. Get the chat from the
second argument with `threadOf(config, context.resourceIdOf)`, and its folder with `workspaceOf(config)`. Arguments come from a model: limit
them in the zod schema.

### Hooks

Hooks take part in every chat's runs, so return quickly and only for chats you care about.

| Hook                           | When                                               | Returns                                                                     |
| ------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------- |
| `options(threadId)`            | as a run is prepared                               | `model`, `promptExtra`, `permissionCap`, or undefined                       |
| `notes(threadId)`              | as a turn starts                                   | lines added to the user's message for the agent; the user does not see them |
| `inbox(threadId)`              | between steps of a run                             | messages that join the run and show in the transcript                       |
| `onEvent(threadId, event)`     | on every event of a run                            | nothing                                                                     |
| `onTurnEnd(threadId, outcome)` | when a turn is over: `done`, `failed` or `stopped` | nothing                                                                     |

- `promptExtra` goes in the system prompt. Keep it the same from turn to turn, or the prompt cache is lost. Put news in `notes`.
- `permissionCap` runs the chat under that permission mode or a stricter one. A feature can never loosen a chat's permission.
- Take a message out of your own list when `inbox` returns it, or it is delivered again at the next step. The same goes for one-time
  `notes`. `inbox` does not start a run: an idle chat gets its messages when it next runs.
- When several hooks answer, `promptExtra` is joined and the strictest `permissionCap` holds. For `model` the first wins: the core's
  hooks come first, then features in registry order.

### Chat lifecycle

- `onThreadDeleted(id)`: delete what you keep for the chat.
- `onThreadForked(fromId, toId)`: copy it. Side chats are not forks.
- `onQuit()`: stop timers and processes. The host awaits cleanup before closing the database.

### Providers

`providers()` adds model services. They appear in Settings beside the built-in ones, which handles keys and model choice.

For a service with an OpenAI-compatible API, the built-in class is enough:

```ts
providers: () => [new CustomOpenAIProvider({ id: 'acme', name: 'Acme', baseUrl: 'https://api.acme.example/v1' })];
```

For anything else, implement `ModelProvider` (`packages/core/src/agent/providers/types.ts`): `meta`, `listModels`, `createChatModel`,
`supportsModality`, `getContextWindow` and `getUsageLimits`. Import both from `@mempengy/feature-api/main`. When you write one:

- Use an `id` no other provider has, without a colon: models are named `provider:model`.
- Never store keys. They arrive in `ctx.apiKey` on each request.
- Send requests through `ctx.fetch ?? fetch`, and pass `ctx.callbacks` to the chat model, or usage is not counted.

### Profiles

A `ModelProfile` changes how the agent works with some models: a prompt suffix, tools to leave out, when to compact, and other
`ProfileSettings` in `packages/core/src/agent/profiles/types.ts`.

```ts
profiles: [
  {
    id: 'acme',
    matchReason: 'Acme model',
    appliesTo: ({ name }) => name.startsWith('acme-'),
    settings: { promptSuffix: 'Answer briefly.' }
  }
];
```

A model gets one profile: the first that applies. The `local` profile, for Ollama and small context windows, is asked first, then
features', then the built-in ones. A broad `appliesTo` therefore replaces the built-in profile for every model it matches.

## IPC

Declare the types once in `shared.ts`. Nothing changes in `packages/shared/src/ipc/` or the preload.

```ts
// shared.ts
export const contract = defineContract<MyApi, MyEvents>(manifest.id);

// main half: a missing or mistyped handler is a compile error
ipc: implement(contract, { read: (threadId) => store.read(threadId) });
context.push(contract, 'changed', { threadId });

// window half
const api = contribClient(contract);
const text = await api.read(threadId);
const off = onContribEvent(contract, 'changed', (e) => reload(e.threadId));
```

Arguments and results are copied between processes: plain data only, no functions or class instances. Types are not checked at runtime,
so check what the window sends. Never build a file path from an id before `context.chat(id)` has found it.

## Window

Defined in `packages/ui/src/contrib-host/types.ts`. The window uses React and signals. Everything is optional.

### Tabs

Tabs in the side pane.

| Field            | Meaning                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| `kind`           | `contrib:<id>`, or `contrib:<id>.<name>` when the feature has several.                                 |
| `meta`, `label`  | Icon, fallback title, and the title in the strip.                                                      |
| `busy(tab, run)` | Whether to show that the agent is using it, for example `run.toolRunning('dice_')`.                    |
| `load`           | Imports the body, a default export, when the tab first opens. Keep heavy packages behind it.           |
| `Actions`        | Buttons in the pane's header.                                                                          |
| `inMenu`         | Return true to offer the tab in the + menu and the empty pane. Read a signal here to follow a setting. |
| `onClose`        | Runs when the tab is closed.                                                                           |

The body gets `tab`, `threadId` (null on the new-chat page), `open` and `dark`. Open a tab yourself with `openTab` from `@mempengy/feature-api/renderer`. Give it
an `id` to have several of one kind:

```ts
openTab(threadId, { kind: 'contrib:dice', id: 'd20', title: 'D20' });
```

### Settings page and experimental switch

`experimental: { icon, title, body, enabled, setEnabled }` adds an opt-in switch to Settings → Experimental → Features. `settings: { group?, label, blurb, icon, Component }` adds a page of its own to Settings: `group: 'personalize'` puts it with the personal pages (as `memory/` does, which also lists it in a code chat's environment menu), `group: 'system'` with the system pages (as `web/` does for its search provider), and no group under Experimental (shown only while `experimental` is on, if both are set). The component or switch reads and writes through your own IPC, and the main half saves with `context.settings`, and keeps keys with `context.secrets` (encrypted, never sent to a window). `scratchpad/` shows an on/off switch end to end: `renderer.ts`, `state.ts` and `main.ts`.

### Tool wording

`toolWords` is how a tool's row reads in the chat: `[done, while running, subject?]`. `{x}` in the text becomes what `subject` returns.
`arg` reads one of the call's text arguments; for a number or anything else it returns an empty string, and `{x}` is dropped.

```ts
toolWords: {
  notes_save: ['Saved “{x}”', 'Saving “{x}”', (arg) => arg('title')];
}
```

### Tool views

A tool view is a component drawn in the chat under the tool's row, for a result that reads better as a chart, a card or a control than
as text. It takes two lines and a component:

```ts
// shared.ts, in the manifest: the call keeps its own row instead of folding into a group
dice_roll: { effect: 'internal', view: true, limits: { repeat: 'free' } }

// renderer.ts
toolViews: { dice_roll: { load: () => import('./DiceResult') } }
```

```tsx
// DiceResult.tsx
import type { ToolViewProps } from '@mempengy/feature-api/renderer';

export default function DiceResult({ output }: ToolViewProps) {
  const value = output.match(/\d+/)?.[0];
  return value ? <div className="grid size-12 place-items-center rounded-lg border bg-card text-xl">{value}</div> : null;
}
```

| Prop       | Meaning                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `args`     | What the agent called the tool with.                                                                           |
| `output`   | The text the tool returned, the same text the agent reads. For structured data, return JSON and parse it here. |
| `threadId` | The chat the call is in.                                                                                       |

- The view appears when the call finishes. While it runs, waits for approval or fails, only the row shows. An error from `safe` counts
  as a failure, so do not start a normal result with `Error: `.
- The row stays above the view, and still opens to show the raw input and output.
- A view is drawn again whenever the chat is opened, from the saved call. Keep it a pure drawing of `args` and `output`: do not start
  work or change data as it mounts. State such as a selected item is lost when the chat closes; save it through your own IPC if it matters.
- If a view throws, it is left out and the error is logged. The row and the rest of the chat are not affected.
- Everything in `output` costs the agent tokens. For large data, return a short summary with an id, and let the view fetch the rest over
  [IPC](#ipc).
- Keep it compact, let it shrink to a narrow window, and start from a `rounded-xl border bg-card` card so it matches the rest of the chat.
- A view cannot send a message to the agent.

### Start and preview

- `start()` runs once as the window loads. Do not make it slow: load what you need in the background.
- `preview` answers your IPC methods when the interface runs in a plain browser, with no main process. Events are not sent there.

### Styling

Use the components in `@/components/ui/` and theme classes such as `bg-card`, `text-muted-foreground` and `border`. Literal colours fail
the tests, and would not follow dark mode.

## Storing data

| What                                          | Where                                                                         | Cleared with chat data | In exports                          |
| --------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------- | ----------------------------------- |
| The feature's settings                        | `context.settings`                                                            | no                     | no                                  |
| Binary assets (images, frames, files)         | `context.blobs` (scoped to `contrib:<id>`)                                    | yes                    | via feature export/blobs            |
| Small files that belong to chats              | files in `context.dataDir()`                                                  | yes                    | yes (as files)                      |
| Data that needs queries, indexes or many rows | the feature's data half (`data/`: tables, migrations, operations)             | yes                    | yes (as JSON, through `exportData`) |

Use `readJson` and `writeJson` from `@mempengy/feature-api/main`: `writeJson` replaces a file in one step, so a crash leaves the old one intact.
`scratchpad/store.ts` is a small store to copy. For data that belongs to chats:

- Name files after `resourceIdOf(threadId)`, and handle `onThreadDeleted` and `onThreadForked`.
- Validate what you read. After an import, a file may come from someone else's export.
- Do not put keys or passwords there: exports carry them.

### A database of its own

Features that need relational tables define a declarative schema in `packages/features/src/<id>/data/schema.ts` and keep generated Kysely migrations in an optional `packages/features/src/<id>/data/migrations/` folder (Django-style). Never import `node:sqlite` or write raw `CREATE TABLE` SQL in `packages/features/` — the host selects the database and applies the migrations for its dialect.

1. **Define your tables in `data/schema.ts`:**

```ts
import { col, defineSchema } from '@mempengy/feature-api/main';

export const schema = defineSchema({
  note: {
    columns: {
      id: col.autoId(),
      chat: col.string(191, { notNull: true }),
      body: col.text({ notNull: true }),
      created_at: col.bigint({ notNull: true }) // always use bigint for epoch-ms timestamps
    },
    indexes: [{ name: 'note_chat', columns: ['chat'] }]
  }
});
```

2. **Generate migrations from the schema diff:**

```sh
# Scans every packages/core/src/domains/*/schema.ts and packages/features/src/*/data/schema.ts and writes DB-agnostic migrations
npm run make:migration

# Target one feature or core domain (optional custom name)
npm run make:migration -- notes --name add_priority
npm run make:migration -- domain:threads --name add_flag

# Create an empty custom migration
npm run make:migration -- --empty notes backfill_defaults

# CI check: fails if any schema.ts has unmigrated changes
npm run make:migration -- --check
```

This creates `data/migrations/0001_initial.ts` (and subsequent `0002_...ts` files), updates `data/migrations/_snapshot.json`, and regenerates `data/migrations/index.ts` with static imports (so it bundles cleanly into Electron `app.asar` and single-binary servers). Never edit a migration that has shipped — edit `schema.ts` and run `npm run make:migration` again.

3. **Declare the data half.** The working half of a feature never gets the database. It calls typed operations on plain values (JSON and `Uint8Array`), so that the data can be on another machine:

- `data/operations.ts`: an interface of families of asynchronous methods, and an `OperationTable` giving each method its kind (`read` or `write`), a zod schema for its arguments and, for big ones, the largest request. What has to happen together is one method. It imports no database.
- `data/database.ts`: the implementation, `(side: FeatureDataSide<Schema>) => Families`. `side.db` is this user's view of the database, `side.blobs` the feature's blobs. Only files under `data/` may use the database (`@mempengy/feature-api/data`); `tests/data-boundary.test.ts` checks it.
- `data/index.ts`: `{ migrations, operations, implement }`, typed `FeatureData<Schema, Families>`.

```ts
export const notesMain: MainFeature = {
  manifest: notes,
  dataHalf: notesData,
  setup(context) {
    const kept = context.dataClient(notesData.operations);

    return {
      onThreadDeleted: (chatId) => kept.notes.dropChat(chatId),
      sweepOrphans: (liveChatIds) => kept.notes.sweep([...liveChatIds]),
      exportData: () => kept.notes.export(),
      importData: (exported, importedChatIds) => kept.notes.import(exported, [...importedChatIds])
    };
  }
};
```

[Write your first feature](../../docs/write-your-first-feature.md#3-store-the-rolls) builds a whole one.

- The database is isolated from the app's tables, so no foreign key reaches a chat. Delete what belongs to a chat in `onThreadDeleted`;
  `sweepOrphans` is called once at start with the ids of every chat, for what a crash left behind.
- `exportData` returns JSON that goes into the export as `features/<id>.json`. On import, `importData` gets it back with the ids of the chats
  the import added; chats that were already here are left alone, so ignore rows that belong to any other. Chat ids do not change.
- A feature that throws in any of these is logged and skipped. It never stops an export, an import or the app.

## Rules

Tests enforce these, most of them in `tests/architecture.test.ts`:

- `packages/core/` and `packages/ui/` import only the three registries, and a feature does not import another feature.
- The main half imports nothing from the window half, or the other way round. `shared.ts` imports from neither.
- A feature imports from core/ui only through the facade, `packages/feature-api/src/` (`main.ts`, `renderer.ts`, `data.ts`; shared helpers live in `packages/shared/src/feature-api/shared.ts`), and the parts in
  `@mempengy/ui/components/ui/`. The facade only re-exports, so the core stays free to move what is behind it. To use something else, add its name to the
  facade in the same change, one name at a time: the core then has to keep it working. npm packages are free to use.
- A file named after a component is capitalized and exports it: `DiceTab.tsx` exports `DiceTab`.
- No file in `packages/features/` may import `node:sqlite` or reference `DatabaseSync` — declare a data half in `data/` and generate its migrations with `npm run make:migration`.
- No new `any`, literal colours, or text written directly in JSX. Take the app's name from `theme.brand` in `packages/themes/src/active`.

## Troubleshooting

| What you see                                              | Likely cause                                                                                                                                        |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| "… is not listed in contrib/…ts"                          | A half is missing from its registry.                                                                                                                |
| `Tool "x" is defined twice.`                              | The name is taken. Start it with your feature's id.                                                                                                 |
| The agent never uses the tool                             | It is in a group that is not loaded, `chats` leaves out this kind of chat, or `invalidateAgents()` was not called after switching it on.            |
| The user is asked before every call                       | The tool has no entry in the manifest, or its effect asks in this permission mode.                                                                  |
| A tool view does not appear                               | `view: true` or the `toolViews` entry is missing (a test checks that they match), the call failed, or the view threw: look in the window's console. |
| The tab is not in the + menu                              | `inMenu` is missing or returns false.                                                                                                               |
| The feature does nothing                                  | Look for `[contrib] <id>: … failed` in the terminal running `npm run dev`.                                                                          |
| A call to the main process returns undefined in a browser | Add the method to `preview`.                                                                                                                        |

## Beyond the plain parts

These are in `FeatureRuntime`, `RendererFeature` and the chat slots. Each has a feature to read.

| What                                                                                                                                                                                                                                                                                                                      | Where                                                                              | Example                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| A kind of artifact: `artifactKinds` in the manifest and in `FeatureArtifactKinds` (`packages/shared/src/artifact-kinds.ts`), `partRules` for claims (and `claimParts` in the window for how a claimed part reads, like "slide 3"), and `artifactTypes` in the window (icon, noun, lazy editor, link card, header buttons) | `packages/core/src/contrib-host/types.ts`, `packages/ui/src/contrib-host/types.ts` | `flow/`, `html/`, `office/`               |
| A tab that is a native view, which freezes into a picture under menus                                                                                                                                                                                                                                                     | `FeatureTab.nativeView`                                                            | `browser/window/`                         |
| Chat slots: a strip under the header, a live card under the rows, approval cards and warnings, tool icons and groups, the places a turn worked in                                                                                                                                                                         | `fillChatSlots` in `packages/ui/src/chat-slots.tsx`                                | `browser/window/register.ts`, `computer/` |
| The app's windows                                                                                                                                                                                                                                                                                                         | `FeatureRuntime.windows`                                                           | `browser/`                                |
| Search what the feature keeps                                                                                                                                                                                                                                                                                             | `FeatureRuntime.search`                                                            | `huddle/`, `worker/`                      |
| A settings page among the system pages                                                                                                                                                                                                                                                                                    | `RendererFeature.settings` with `group: 'system'`                                  | `computer/`                               |
| A tool whose result holds a view                                                                                                                                                                                                                                                                                          | `ContribTool.shows: 'window' \| 'page'`, `needsVision`                             | `computer/`, `browser/`                   |
| Reading and writing files of a format the feature owns                                                                                                                                                                                                                                                                    | `FeatureRuntime.fileEngines` (`packages/core/src/file-engine.ts`)                  | `office/`                                 |

### Capabilities

What the core would otherwise keep to itself, a feature asks for in its manifest's `capabilities` (`CAPABILITIES` in `packages/shared/src/contrib.ts`). A part that needs one is ignored without it.

| Capability        | Lets the feature                                                              |
| ----------------- | ----------------------------------------------------------------------------- |
| `participants`    | sign documents and comments as the agents it runs, and name them              |
| `claims`          | hold claims on parts of documents, enforced on every agent write              |
| `agent-extension` | change the chat's agent: its prompt, its rules, what it may see               |
| `full-hooks`      | give run hooks that decide more (a role, who takes a message), as `fullHooks` |
| `runs`            | start and stop runs, read and write transcripts, documents and comments       |
| `core-stores`     | read the app's database and stores directly (`context.core`)                  |

Every feature imports from the core only through `packages/feature-api/src/` and `@/components/ui/`. A feature of plain tools, tabs and settings needs no capabilities. The kinds of artifact (`flow`, `html`, `a2ui`, `office`) declare `core-stores` for the documents' store, `browser` and `computer` add `agent-extension` and `runs`, and the huddle declares all six.

## What is not covered

A feature cannot yet add a slot to the composer's toolbar beyond the ones in `ChatSlots`, and it cannot create chats of its own kind without the `runs` capability. If a feature needs a new extension point, add the point to `packages/core/` or `packages/ui/` first, as its own change, and say so in the pull request.
