# Write your first feature

This guide builds a small feature, `dice`, from an empty folder to a tested change. When you finish, the agent can roll a die, the chat draws the result as a card, a tab lists the chat's rolls, and the rolls are kept in a database of their own. Plan on an hour.

Every file below is real: the feature was built, type-checked and tested exactly as written. Read [ARCHITECTURE.md](../ARCHITECTURE.md) first for the map, and keep [`packages/features/README.md`](../packages/features/README.md) open as the reference. For a finished feature to read, `packages/features/src/scratchpad/` uses each extension point once, and `packages/features/src/meeting/` is the smallest one with a card in the chat.

## What you need to know first

- A feature is split across two folders: its manifest, copy, and pure shared code live in `packages/shared/src/features/<id>/`, and its main/window/data halves live in `packages/features/src/<id>/`. It is compiled into the app, so there is no runtime loading and most mistakes are a type error or a failing test.
- It has two halves because the app has two processes. The **main** half has Node, the file system and database access, and no DOM. The **window** half has the DOM and no Node. They talk over typed channels that the feature declares once.
- The core never names a feature. It reads three lists (`packages/shared/src/features/registry.ts`, `packages/features/src/main.ts`, `packages/features/src/renderer.ts`), and you add a line to each.
- Tests enforce the boundaries (`tests/architecture.test.ts`). A feature imports from the core only through the facade, `packages/feature-api/src/` (`main.ts`, `renderer.ts`, `shared.ts`), and the parts in `@/components/ui/`. The facade only re-exports, so the core stays free to move what is behind it.

## The folders

```
packages/shared/src/features/dice/
  shared.ts            the manifest and the channels, read by both halves
  copy.ts              every word people read
  common/roll.ts       pure logic, no Electron

packages/features/src/dice/
  main.ts              the main half
  renderer.ts          the window half
  data/schema.ts       declarative table definitions
  data/operations.ts   what may be asked of the data, and database.ts and index.ts that answer it
  data/migrations/     generated Kysely migrations (`0001_initial.ts`, `_snapshot.json`, `index.ts`)
  server/tools.ts      the agent's tool
  window/DiceTab.tsx   the tab
  window/DiceResult.tsx  the card in the chat
tests/main/dice.test.ts
```

The split into `server/`, `common/` and `window/` is what the larger features use (`flow`, `browser`, `computer`, `huddle`). A tiny feature can keep everything beside `main.ts`, as `scratchpad` does. Start flat and split when a file passes a few hundred lines.

## 1. Describe it

The manifest says what the feature adds. Its `id` is the folder's name, and every tool, group and tab kind starts with it.

```ts
// packages/shared/src/features/dice/shared.ts
import { defineContract, type FeatureManifest } from '../../contrib';

/** What the window calls. */
export interface DiceApi {
  list: (threadId: string) => number[];
}

/** What the main process tells the window. */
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
    // `view: true` is what makes the chat draw `window/DiceResult.tsx` under the call.
    dice_roll: { effect: 'internal', view: true, limits: { repeat: 'free' } }
  },
  toolGroups: {
    dice: {
      summary: 'dice for games and random choices',
      tools: ['dice_roll'],
      guide: 'Roll once for each decision. Do not roll again to get a better number.'
    }
  }
};
```

- `effect: 'internal'` says the tool only touches what the app keeps itself, so it never asks the user. Pick the effect that matches the most the tool can do: the table is in [`packages/features/README.md`](../packages/features/README.md#tool-entries). A tool with no entry counts as `external` and asks every time.
- `limits.repeat: 'free'` says rolling the same die twice is normal. Use `'guard'` where the same call giving the same result again means the agent is stuck.
- A tool in a group is held back until the agent loads the group, so a chat that never needs dice pays nothing for it.
- `defineContract` carries the types of the channels, so a wrong name or argument does not compile.

## 2. Keep the logic pure

```ts
// packages/shared/src/features/dice/common/roll.ts
/** Pure, so a test needs no setup: `random` gives a number from 0 up to, not including, 1. */
export function rollDie(sides: number, random: () => number = Math.random): number {
  return 1 + Math.floor(random() * sides);
}
```

Pure code needs no setup to test. Put every decision that is not about Electron in a file like this.

## 3. Store the rolls

Features never import `node:sqlite` or write raw `CREATE TABLE` SQL. Instead, declare your tables in `data/schema.ts` and generate portable Kysely migrations (the host runs them against SQLite, PostgreSQL, or MySQL depending on the deployment).

```ts
// packages/features/src/dice/data/schema.ts
import { col, defineSchema } from '@mempengy/feature-api/main';

export const schema = defineSchema({
  roll: {
    columns: { id: col.autoId(), chat: col.text({ notNull: true }), value: col.integer({ notNull: true }) },
    indexes: [{ name: 'roll_chat', columns: ['chat'] }]
  }
});
```

Generate the initial migration from your schema:

```sh
npm run make:migration -- dice
```

This creates `packages/features/src/dice/data/migrations/0001_initial.ts`, updates `_snapshot.json`, and generates `index.ts` exporting `migrations` with static imports (so it bundles cleanly into Electron and standalone server builds). For later schema changes, edit `data/schema.ts` and run `npm run make:migration -- dice` again—never edit a migration that has already shipped. Use `col.string(191, ...)` for indexed/key string columns and `col.bigint({ notNull: true })` for epoch-millisecond timestamps so they fit in PostgreSQL and MySQL too.

Those tables are part of the feature's **data half**, `data/`. The other half of the feature (`server/`, `main.ts`) never gets the database: it calls typed operations with plain values (JSON and `Uint8Array`), so that the data can later live on another machine. First say what the operations are, with what each one's arguments may look like:

```ts
// packages/features/src/dice/data/operations.ts
import { z } from 'zod';
import { read, write, type OperationTable } from '@mempengy/feature-api/main';

export interface DiceData {
  rolls: {
    add(chat: string, value: number): Promise<void>;
    list(chat: string): Promise<number[]>;
    copy(from: string, to: string): Promise<void>;
    remove(chat: string): Promise<void>;
    /** Removes the rolls of every chat that is not among these. */
    sweep(liveChatIds: string[]): Promise<void>;
    /** Every roll, for an export. */
    all(): Promise<{ chat: string; value: number }[]>;
  };
}

const chat = z.string().max(200);

export const diceOperations: OperationTable<DiceData> = {
  'rolls.add': write(z.tuple([chat, z.number().int()])),
  'rolls.list': read(z.tuple([chat])),
  'rolls.copy': write(z.tuple([chat, chat])),
  'rolls.remove': write(z.tuple([chat])),
  'rolls.sweep': write(z.tuple([z.array(chat)]), 10_000_000),
  'rolls.all': read(z.tuple([]))
};
```

`read` changes nothing and `write` does; the optional number is the most characters a request may take. What has to happen together is one operation. Then implement them on the database, and declare the half:

```ts
// packages/features/src/dice/data/database.ts
import type { Generated } from 'kysely';
import type { FeatureDb } from '@mempengy/feature-api/data';
import type { FeatureDataSide } from '@mempengy/feature-api/main';
import type { DiceData } from './operations';

export interface DiceDatabase {
  roll: { id: Generated<number>; chat: string; value: number };
}

export function createDiceData({ db }: FeatureDataSide<DiceDatabase>): DiceData {
  const rolls = db.kysely;
  const list = async (chat: string) => (await db.all(rolls.selectFrom('roll').orderBy('id').select('value').where('chat', '=', chat))).map((row) => row.value);
  const remove = async (chat: string) => void (await db.run(rolls.deleteFrom('roll').where('chat', '=', chat)));

  return {
    rolls: {
      list,
      remove,
      all: () => db.all(rolls.selectFrom('roll').orderBy('id').select(['chat', 'value'])),
      add: async (chat, value) => void (await db.run(rolls.insertInto('roll').values({ chat, value }))),
      copy: (from, to) =>
        db.transaction(async (tx) => {
          const copied = await tx.selectFrom('roll').select('value').where('chat', '=', from).orderBy('id').execute();
          for (const { value } of copied) {
            await tx.insertInto('roll').values({ chat: to, value }).execute();
          }
        }),
      sweep: async (liveChatIds) => {
        const live = new Set(liveChatIds);
        for (const { chat } of await db.all(rolls.selectFrom('roll').select('chat').distinct())) {
          if (!live.has(chat)) {
            await remove(chat);
          }
        }
      }
    }
  };
}
```

```ts
// packages/features/src/dice/data/index.ts
import type { FeatureData } from '@mempengy/feature-api/main';
import { createDiceData, type DiceDatabase } from './database';
import { migrations } from './migrations';
import { diceOperations, type DiceData } from './operations';

export const diceData: FeatureData<DiceDatabase, DiceData> = { migrations, operations: diceOperations, implement: createDiceData };
```

The database is one user's view: an operation reads and writes that user's rows only, whatever ids it is given.

The feature owns its tables and removes what belongs to a deleted chat itself (step 5). For a few small values, `context.settings` or a JSON file in `context.dataDir()` is enough: see [storing data](../packages/features/README.md#storing-data).

## 4. Give the agent a tool

Words people read go in `copy.ts`, never in JSX or next to the logic.

```ts
// packages/shared/src/features/dice/copy.ts
/** Every word people read, in one place. */
export const copy = {
  title: 'Dice',
  empty: 'No rolls in this chat yet.',
  rolled: ['Rolled a die', 'Rolling a die']
} as const;
```

```ts
// packages/features/src/dice/server/tools.ts
import { tool } from 'langchain';
import { z } from 'zod';
import { safe, threadOf, type FeatureContext } from '@mempengy/feature-api/main';
import { rollDie } from '@mempengy/shared/features/dice/common/roll';
import { diceContract } from '@mempengy/shared/features/dice/shared';
import type { DiceData } from '../data/operations';

export function createDiceTools(context: FeatureContext, kept: DiceData) {
  return [
    tool(
      safe(async ({ sides }: { sides: number }, config) => {
        // Side chats and helpers share their parent's rolls, so everything is stored under the chat that owns them.
        const threadId = threadOf(config, context.resourceIdOf);
        const value = rollDie(sides);
        await kept.rolls.add(threadId, value);
        context.push(diceContract, 'rolled', { threadId, value });

        return JSON.stringify({ sides, value });
      }),
      {
        name: 'dice_roll',
        description: 'Roll one die and return the number.',
        schema: z.object({ sides: z.number().int().min(2).max(1000).describe('How many sides the die has.') })
      }
    )
  ];
}
```

- `safe` turns an error into a message the agent can act on, instead of ending the run.
- `threadOf(config, context.resourceIdOf)` finds the chat the call is in. Side chats and helpers share their parent's data, so store under `resourceIdOf`.
- The model writes the arguments, so limit them in the zod schema.
- The tool returns JSON, because the card in step 7 reads it. Everything a tool returns also costs the agent tokens, so keep it short.

## 5. Write the main half

```ts
// packages/features/src/dice/main.ts
import { implement, type MainFeature } from '@mempengy/feature-api/main';
import { createDiceTools } from './server/tools';
import { diceData } from './data';
import { dice, diceContract } from '@mempengy/shared/features/dice/shared';

export const diceMain: MainFeature = {
  manifest: dice,
  dataHalf: diceData,
  setup(context) {
    const kept = context.dataClient(diceData.operations);

    return {
      tools: () => createDiceTools(context, kept),
      // Every id that comes from the window is checked with `context.chat` before it is used.
      ipc: implement(diceContract, { list: (threadId) => (context.chat(threadId) ? kept.rolls.list(context.resourceIdOf(threadId)) : []) }),
      onThreadDeleted: (threadId) => kept.rolls.remove(threadId),
      onThreadForked: (fromThreadId, toThreadId) => kept.rolls.copy(fromThreadId, toThreadId),
      // Once at start, with every chat that exists: drop what a crash left behind.
      sweepOrphans: (liveChatIds) => kept.rolls.sweep([...liveChatIds]),
      exportData: () => kept.rolls.all(),
      importData: async (exported, importedChatIds) => {
        // Whoever wrote the file may not be this app, so check each row.
        for (const row of Array.isArray(exported) ? exported : []) {
          if (typeof row?.chat === 'string' && importedChatIds.has(row.chat) && Number.isInteger(row.value)) {
            await kept.rolls.add(row.chat, row.value);
          }
        }
      }
    };
  }
};
```

`setup` runs once for each user, before that user's window can call anything, and what it returns is the feature's `FeatureRuntime` for that user. On a server with many users it runs many times in one process. Everything in the runtime is optional. These are the hooks a feature with data of its own should fill:

| Member                              | When it runs                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| `tools`                             | each time an agent is built                                                                       |
| `ipc`                               | the window calls a channel; a missing or mistyped handler is a compile error                      |
| `onThreadDeleted`, `onThreadForked` | a chat is deleted, or copied by a fork                                                            |
| `sweepOrphans`                      | once at start, for what a crash left behind                                                       |
| `exportData`, `importData`          | an export is made, or one is imported; check every row, because a file may come from someone else |
| `isBusy`                            | before an idle user is closed: say true while closing would lose work                             |
| `onQuit`                            | the user is closed, or the app quits: stop timers, child processes and listeners                  |

Check each id that comes from the window with `context.chat(id)` before you use it, and never build a file path from an id first.

### One setup for each user

Everything the context gives (settings, secrets, folders, the database, `push`) belongs to one user, and the feature is never told which. You write no code to keep users apart, as long as you keep these rules (the whole design is in [user-scopes.md](user-scopes.md)):

1. Keep state in what `setup` makes, never at module level. A variable outside `setup` is shared by every user.
2. `setup` must not assume it is the only one, bind a fixed port or path, or reset rows that another live process owns. It may also run again for the same user, after their idle feature was closed.
3. `onQuit` stops timers, child processes and listeners. `isBusy` says when closing would lose work.
4. Do not import from `ownership`. In a timer or a listener that acts on a chat, use `context.runForChat`.

What is code and holds nothing, `providers`, `fileEngines` and `partRules`, goes on the `MainFeature` object beside `setup`, and is registered once per process.

## 6. Write the window half

```tsx
// packages/features/src/dice/window/DiceTab.tsx
import { useEffect, useState } from 'react';
import { contribClient, onContribEvent, type BodyProps, type ContribTab } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/dice/copy';
import { diceContract } from '@mempengy/shared/features/dice/shared';

const api = contribClient(diceContract);

export default function DiceTab({ threadId }: BodyProps<ContribTab>) {
  const [rolls, setRolls] = useState<number[]>([]);

  useEffect(() => {
    if (!threadId) {
      setRolls([]);

      return;
    }

    let isCurrent = true;
    const load = () => void api.list(threadId).then((list) => isCurrent && setRolls(list ?? []));
    load();
    const stopListening = onContribEvent(diceContract, 'rolled', load);

    return () => {
      isCurrent = false;
      stopListening();
    };
  }, [threadId]);

  return <div className="p-4 text-[13px]">{rolls.length ? rolls.join(', ') : copy.empty}</div>;
}
```

```tsx
// packages/features/src/dice/window/DiceResult.tsx
import type { ToolViewProps } from '@mempengy/feature-api/renderer';

/** A pure drawing of what the call returned: it is drawn again each time the chat opens. */
export default function DiceResult({ output }: ToolViewProps) {
  const { value } = JSON.parse(output) as { value: number };

  return <div className="grid size-12 place-items-center rounded-xl border bg-card text-xl">{value}</div>;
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
      load: () => import('./window/DiceTab'),
      inMenu: () => true
    }
  ],
  toolWords: { dice_roll: [...copy.rolled] },
  toolViews: { dice_roll: { load: () => import('./window/DiceResult') } },
  // Answers the calls above when the interface runs in a plain browser, with no main process.
  preview: { list: () => [4, 2, 6] }
};
```

- `kind: 'contrib:dice'` names the tab. A feature with several tabs uses `contrib:<id>.<name>`.
- `load` imports the body only when the tab first opens, so heavy packages stay out of the first bundle.
- `inMenu` puts the tab in the … menu. Read a signal there to follow a setting.
- `toolWords` is how the call's row reads in the chat: `[done, while running]`.
- A tool view is drawn again each time the chat opens, so keep it a pure drawing of `args` and `output`: start no work and change no data when it mounts. If it throws, it is left out and the rest of the chat is not affected.
- `preview` answers the channels when the interface runs in a plain browser with no main process.
- Use the theme's classes (`bg-card`, `text-muted-foreground`) and the parts in `@/components/ui/`. A literal colour fails the tests and would not follow dark mode.

## 7. Register it

Add the feature to each of the three lists.

| File                                        | Add                                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/features/registry.ts`  | `import { dice } from './dice/shared';` and `dice` in `manifests` (`contracts` is derived automatically)   |
| `packages/features/src/main.ts`             | `import { diceMain } from './dice/main';` and `diceMain` in `mainFeatures`                                 |
| `packages/features/src/renderer.ts`         | `import { diceRenderer } from './dice/renderer';` and `diceRenderer` in `rendererFeatures`                 |

To remove a feature, delete its folders and its registry lines.

## 8. Test it

A feature runs without Electron: `createFeatureHost([feature], deps)` sets it up for one user (`local`, unless `deps.ownerId` says another) with temporary folders, and the test calls its tools, channels and hooks directly.

```ts
// tests/main/dice.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rollDie } from '@mempengy/shared/features/dice/common/roll';
import { diceMain } from '@mempengy/features/dice/main';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import { channelOf, type ContribEvent } from '../../packages/shared/src/contrib';
import { openFeatureDatabases } from '../support/db-fixture';

/** A host with one chat, `c1`, and a side chat `side` that shares its rolls. */
async function startHost() {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-dice-'));
  const sent: ContribEvent[] = [];
  const deps: HostDeps = {
    settingsDir: join(dir, 'config'),
    dataDir: join(dir, 'data'),
    openDatabase: openFeatureDatabases(join(dir, 'databases')),
    chat: (id) => (id === 'c1' || id === 'side' ? { id, mode: 'work', title: id } : undefined),
    resourceIdOf: (id) => (id === 'side' ? 'c1' : id),
    rootOf: () => null,
    spawnIsolated: () => {
      throw new Error('This test starts no programs.');
    },
    astGrep: async () => null,
    invalidateAgents: () => undefined,
    windowOfSender: () => undefined,
    send: (event) => sent.push(event)
  };

  const host = await createFeatureHost([diceMain], deps);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  host.registerIpc((channel, listener) => void handlers.set(channel, listener));
  const list = (threadId: string) => handlers.get(channelOf('dice', 'list'))!(null, threadId) as Promise<number[]>;

  return { host, sent, list };
}

test('a die gives a number from 1 up to the number of sides', () => {
  assert.equal(
    rollDie(6, () => 0),
    1
  );
  assert.equal(
    rollDie(6, () => 0.999),
    6
  );
});

test('a roll is kept for the chat that owns it, announced, and shown to the window', async () => {
  const { host, sent, list } = await startHost();
  const [roll] = host.tools() as unknown as { invoke: (input: object, config: object) => Promise<string> }[];
  const result = JSON.parse(await roll.invoke({ sides: 6 }, { configurable: { thread_id: 'side' } }));

  assert.equal(result.sides, 6);
  assert.deepEqual(await list('c1'), [result.value], 'a side chat rolls into its parent');
  assert.deepEqual(sent, [{ feature: 'dice', name: 'rolled', payload: { threadId: 'c1', value: result.value } }]);
  assert.deepEqual(await list('nobody'), [], 'a chat that does not exist has no rolls');
});

test('rolls follow a fork, leave with a deleted chat, and survive an export and import', async () => {
  const { host, list } = await startHost();
  const [roll] = host.tools() as unknown as { invoke: (input: object, config: object) => Promise<string> }[];
  await roll.invoke({ sides: 20 }, { configurable: { thread_id: 'c1' } });
  const exported = (await host.exportData()).dice as { chat: string; value: number }[];

  assert.equal(exported.length, 1);
  await host.threadForked('c1', 'c1');
  assert.equal((await list('c1')).length, 2, 'a fork copies the rolls');
  await host.threadDeleted('c1');
  assert.deepEqual(await list('c1'), []);

  await host.importData('dice', [...exported, { chat: 'someone-else', value: 3 }, { chat: 'c1', value: 'x' }], new Set(['c1']), {} as never);
  assert.deepEqual(await list('c1'), [exported[0].value], 'only valid rows of the chats that were imported come in');
});
```

Name each test as a sentence about behaviour. Use the fakes in `tests/support/` where they fit, and no mocks of Electron.

## 9. Run the checks

```sh
npm run make:migration -- --check
npm run check:database
npm run format
npm run lint        # add no new warnings
npm run typecheck
npm test
```

Then `npm run dev`, ask the agent to roll a twenty-sided die, and open Dice from the … menu of the side pane. The card should appear under the call, and the tab should list the number.

## Where to go next

Each of these is a real feature to read. Start with the one that is closest to what you want.

| You want to…                                                                       | Read                                                                                  | The extension point                                                   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Show a tool's result as a card                                                     | `packages/features/src/meeting/`                                                      | `toolViews`, `view: true`                                             |
| Add a switch or a page to Settings                                                 | `packages/features/src/scratchpad/`, `packages/features/src/computer/window/`         | `experimental`, `settings` (`group: 'system'` for a system page)      |
| Add a kind of artifact with its own editor                                         | `packages/features/src/flow/`                                                         | `artifactKinds`, `FeatureArtifactKinds`, `artifactTypes`, `partRules` |
| Add something beside the chat that paints natively                                 | `packages/features/src/browser/`                                                      | `FeatureTab` with `nativeView`, `fillChatSlots`                       |
| Put something in the chat itself: a strip, a live card, approval words, tool icons | `packages/features/src/browser/window/register.ts`, `packages/features/src/computer/` | `fillChatSlots` (`packages/ui/src/chat-slots.tsx`)                    |
| React to runs, change the prompt, make a chat stricter                             | `packages/features/src/worker/`, `packages/features/src/huddle/`                      | `hooks` and `capabilities`                                            |
| Be told about app windows                                                          | `packages/features/src/browser/`                                                      | `FeatureRuntime.windows`                                              |
| Make the chat's agents, claims and comments                                        | `packages/features/src/huddle/`                                                       | the `participants`, `claims`, `runs` capabilities                     |
| Connect a model service                                                            | `packages/features/README.md#providers`                                               | `providers`                                                           |
| Search what the feature keeps                                                      | `packages/features/src/huddle/`                                                       | `search`                                                              |

## When something is not working

| What you see                         | Likely cause                                                                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "… is not listed in contrib/…ts"     | A half is missing from its registry.                                                                                                                                               |
| `Tool "x" is defined twice.`         | The name is taken. Start it with your feature's id.                                                                                                                                |
| The agent never uses the tool        | It is in a group that is not loaded, `chats` leaves out this kind of chat, or `invalidateAgents()` was not called after a switch.                                                  |
| The user is asked before every call  | The tool has no manifest entry, or its effect asks in this permission mode.                                                                                                        |
| The card does not appear             | `view: true` or the `toolViews` entry is missing (a test checks that they match), the call failed, or the view threw: look in the window's console.                                |
| The tab is not in the … menu         | `inMenu` is missing or returns false.                                                                                                                                              |
| The feature does nothing             | Look for `[contrib] <id>: … failed` in the terminal running `npm run dev`.                                                                                                         |
| An architecture test names an import | The name is not in the facade. Add it to `packages/feature-api/src/` in the same change, one name at a time, and say so in the pull request: the core then has to keep it working. |

If the feature needs an extension point that does not exist, add the point to `packages/core/` or `packages/ui/` first, as its own change, and say so in the pull request.
