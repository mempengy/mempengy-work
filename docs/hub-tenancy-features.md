# Tenancy for features (contrib)

Status: **built** (steps 1 to 5 of section 3; see "As built" at the end). This extends [hub-tenancy.md](hub-tenancy.md), which covers the core. The audit below is of the tree as of the tenancy commit.

## 1. Audit

### Feature databases

Five features keep their own SQLite database (`<history>/contrib/<id>/feature.db`), opened through `createFeatureDb`. The tenancy plugin is not installed on them and none of their 16 tables has an owner column.

| Feature     | Table                                           | Keyed by                                      | Kind                         |
| ----------- | ----------------------------------------------- | --------------------------------------------- | ---------------------------- |
| visuals     | `visuals_shown`                                 | `thread_id` (a chat)                          | chat row                     |
| worker      | `workers`                                       | `thread_id` (pk), `parent_thread_id`          | chat row                     |
| computer    | `chat_access`                                   | `thread_id` (pk)                              | chat row (a permission flag) |
| huddle      | `huddles`                                       | `thread_id`                                   | chat row                     |
| huddle      | `huddle_members`                                | `thread_id` (pk), `huddle_id`                 | chat row                     |
| huddle      | `huddle_focus`                                  | `thread_id` (pk)                              | chat row                     |
| huddle      | `chat_hats`                                     | `thread_id`                                   | chat row                     |
| huddle      | `hats`                                          | `id`                                          | the user's own library       |
| huddle      | `huddle_teams`                                  | `id`                                          | the user's own library       |
| huddle      | `huddle_messages`, `huddle_questions`           | `huddle_id`                                   | child                        |
| huddle      | `huddle_inbox`                                  | `recipient`, `message_id`                     | child                        |
| code-review | `review_sessions`                               | `id` (repo path, host, slug)                  | the user's own work          |
| code-review | `local_threads`, `private_notes`, `review_runs` | `session_id`                                  | child                        |
| code-review | `local_comments`                                | `thread_id` (a review thread, **not** a chat) | grandchild                   |

Findings:

- **No table is shared.** Every one belongs to a chat or to the user's own library, so the "shared table" escape hatch has no user today.
- **No foreign keys are declared**, and the chat links point at the core database, which is a different file. Ownership cannot be derived from foreign keys the way it is for the core schemas.
- Twelve features have no database at all (a2ui, browser, codegraph, flow, git, html, lsp, meeting, memory, office, scratchpad, web). They keep state in memory, in a settings file, in secrets, or in the core's stores through the `core-stores` capability, which is already scoped.

### Other state a feature owns

| State                     | Where                                         | Who uses it                                                           | Problem                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings file             | `<config>/contrib/<id>.json`, one per feature | code-review, codegraph, computer, huddle, memory, scratchpad, web     | **Shared by every user.**                                                                                                                                                                    |
| Secrets                   | `settings.featureSecrets(id)`                 | code-review, web                                                      | **Defect:** `contextFor` calls `secretsOf(id)` once at start-up, so it binds the `local` user's secrets. Every user then reads and writes `local`'s keys (the web feature's search API key). |
| `cacheDir()`              | `<cache>/contrib/<id>`                        | code-review (bare git clones)                                         | **Shared.** A clone fetched with one user's token is served to another user asking for the same repository slug, so a private repo's contents leak without the token.                        |
| `dataDir()`               | `<history>/contrib/<id>`                      | no feature in the tree                                                | Shared in principle.                                                                                                                                                                         |
| `blobs`                   | root blob store, scoped `contrib:<id>`        | visuals                                                               | Already safe: `scope()` returns the owner-aware view.                                                                                                                                        |
| Core stores               | `ctx.core`                                    | a2ui, browser, computer, flow, html, huddle, office, visuals, worker  | Already scoped by the plugin.                                                                                                                                                                |
| In-memory maps and timers | feature process                               | huddle (`timers`, `lastSaid`), worker, code-review (`activeContexts`) | Keyed by random chat IDs, so no collision, but see "ambient owner" below.                                                                                                                    |

### Entry points that carry a chat ID

Feature IPC handlers take chat IDs straight from the client. The count of source files that mention one: huddle 36, computer 15, browser 13, worker 7, code-review 7, visuals 4, office 5, scratchpad 4. Once the tables are scoped, a handler that only reads or writes its own tables is safe, because another user's chat ID matches no row. A handler with a **side effect outside the database** is not: the browser and computer features act on a live page or a desktop, and a request for another user's chat ID reaches it. The existing `ContractOptions.scoped` marks "host-owned IDs" for the multi-host case and is the right place to say which arguments are chat IDs.

### The ambient-owner gap

The owner is ambient (`AsyncLocalStorage`) and flows from the request that started a run to everything the run does. It is **lost** wherever work starts without a request: a restart's recovery, a timer that fires after a restart, a bus listener for a job that outlives the request, `onThreadDeleted` from a sweep. Such work would run as `local` and write rows stamped `local`. Today this is harmless on the single-user server and wrong on a Hub.

## 2. Design

One rule: **a feature never writes tenancy code, and a feature cannot forget it.** Everything below is done by the host.

### 2.1 Every feature table is owned, by construction

The host wraps the `MigrationBuilder` it hands to a feature. `createTable` appends

```
owner_id  string(191)  not null  default 'local'   + index (owner_id)
```

to every table. The installed plugin is the same `OwnerScopePlugin`, built from the migrated database's own metadata (`PRAGMA table_info` on SQLite, `information_schema` on Postgres) instead of from foreign keys: a table is owned if it has `owner_id`.

- **Why not derive it from foreign keys:** the feature tables have none, and the link to a chat crosses database files. Stamping `owner_id` on every row makes each table self-sufficient, so there are no parent look-ups, no child inserts that escape a parent check, and no cross-file joins.
- **Existing rows** become `local` through the column default. A Hub starts empty, and a single-user install keeps working.
- **Shared tables** need `createTable(name, { shared: true })`, which is the only way to skip the column. A test lists every shared table across features and expects the list to be empty; adding one is a reviewed change.
- **Cost:** one indexed column per row, and a bigger primary key on chat-keyed tables. The `thread_id` primary keys stay: chat IDs are random, and the plugin's upsert guard already stops an upsert from overwriting another owner's row.

### 2.2 The owner comes from the chat, not from the stack

Add `ownerId` to `ThreadStore`'s cached metadata and expose `runForChat(threadId, work)`, which re-enters `runAsOwner(ownerOf(threadId), work)`. The host uses it in every place a feature is called about a chat without a request behind it:

- the run hooks (`options`, `notes`, `inbox`, `onEvent`, `onTurnEnd`) and `onThreadDeleted`, `onThreadForked`;
- bus listeners registered through `listen`, which receive `threadId`;
- the huddle and worker timers, through a `ctx.runForChat` the feature uses in the callback.

Work not about a chat (`sweepOrphans`, recovery, `flush`) runs unscoped, as the core's recovery sweep does.

### 2.3 Chat IDs from a client are checked before dispatch

Extend the contract so a feature says which arguments are chat IDs:

```ts
defineContract<Api>('computer', { chats: { setAccess: [0], status: [0] } });
```

The host checks each listed argument against the caller (the same test as `sessions.assertOwned`) before it calls the handler, and answers "Chat not found" for another user's. The same check backs `ctx.chat(threadId)`, which today answers for any ID. A source-scanning test fails when a contract method has a parameter named `threadId`, `chatId` or `parentThreadId` and is not listed, so a new method cannot ship unchecked.

### 2.4 Per-user settings, secrets and folders

- **Settings file:** per user by default, under `<config>/users/<hash>/contrib/<id>.json` (the same layout the core's settings use). A feature may declare `settings: 'deployment'` in its manifest for what an operator sets for everyone; that is read-only to users and is where the policy work in 3.5 will write.
- **Secrets:** `ctx.secrets` resolves the owner on every call instead of binding at start-up. This fixes the defect above.
- **`cacheDir()` and `dataDir()`:** a `users/<hash>` subfolder per owner, created on first use. Code-review's clone cache is then per user, which restores the rule that a clone is only served to someone who could fetch it.

### 2.5 Tests that keep it true

1. **Boot every feature with two owners.** For each feature with a database, write a row as Alice and assert Bob sees none, for every table, enumerated from the migrated schema so a new table is covered without editing the test.
2. **The shared-table list is empty.**
3. **Chat-ID contract test**, as in 2.3.
4. **Owner re-entry:** a hook fired with no request in scope writes rows owned by the chat's owner, not `local`.
5. **Secrets, settings and cache** are different for two users.
6. The single-user path is unchanged: the existing feature tests run with the plugin on, as the core tests now do.

## 3. Order of work

1. ~~Fix the two defects now: per-call secrets, and per-user `cacheDir`.~~ **Done.** `ctx.secrets` looks the caller up on every call (and the in-memory fallback is per user), `ctx.cacheDir()` returns the caller's own folder (`<cache>/<id>/users/<hash>`, `local` keeping `<cache>/<id>`), and code-review builds one clone cache per folder instead of one at start-up. Covered by `tests/main/tenancy-features.test.ts`.
2. `ownerId` in the thread cache, `runForChat`, and its use in the hooks and listeners (2.2).
3. Migration wrapper, plugin on feature databases, and the two-owner test (2.1, 2.5.1–2).
4. Contract `chats` declaration, host check, `ctx.chat`, and the scanning test (2.3).
5. Per-user settings files and `dataDir` (2.4).

Steps 1 to 3 close the data leak; step 4 closes the side-effect leak. Steps 2 and 3 are the bulk of the work.

## 4. Open questions

- **Deployment settings:** which of the seven settings files are really operator config (codegraph and memory look like it) and which are user preference. This needs a look at each file's fields, and the answer is a manifest line, not a design change.
- **Hats and teams** are the user's own library, so they are owned. A Hub operator may later want a shared library; that would be a `shared` table with a role check, and belongs to 3.5.
- **Postgres:** the same column and plugin apply. Row-level security on feature tables comes with the core's.

## 5. As built

Sections 1 to 4 are the audit and design as first written. Since then every feature is set up once for each user ([user-scopes.md](user-scopes.md)), so what the audit says about state made at start-up no longer holds. Differences from the design above, and what is still open:

- **Owner column, step 2.1.** Instead of rewriting `createTable`, the host reads the tables the migrations declare by running them against a recording builder (`declaredTables`), then adds `owner_id` and an index to any of them that lack it (`openOwnedFeatureDatabase`, in `contrib-host/feature-ownership.ts`). One step covers a new table, a table made by a later migration, and a database that existed before tenancy. The only opt-out is `shared: true` on a `TableDef`; `tenancy-feature-databases.test.ts` requires that no feature uses it.
- **One setup per user.** The host of a user's features (`createFeatureHost`) is made with their `ownerId`. Their settings, secrets, folders and database are bound to it, and everything the core calls of a feature runs as them. A feature keeps its state in what `setup` makes, so it has nothing that two users could share.
- **Owner from the chat, 2.2.** `ThreadStore` caches each chat's owner (`ownerOf`, `runForChat`, `isVisibleToCaller`). The host runs the run hooks, `onThreadDeleted`, `onThreadForked` and the event bus's listeners as that user, refuses a chat that is someone else's, and gives features `ctx.runForChat` for timers and the like.
- **Chat arguments, 2.3.** Contracts list chat argument positions under `chats`; the host refuses a call that names a chat the caller does not own, with the same "Chat not found" a missing chat gives. `ctx.chat()` answers undefined for someone else's chat, and `ctx.isOwnChat` and `ctx.assertChat` are there for ids that are not contract arguments. `tenancy-contracts.test.ts` scans every feature's API interface and fails when a method takes a parameter named for a chat and its contract does not list it. A Hub user cannot name a chat that does not exist; the single-user app still can, as before.
- **Row-level security** covers the feature tables on Postgres, as it does the core's.
- **Events.** `ctx.push` always reaches the owner's windows only, also from a timer.
- **Browser tabs.** A tab is named by an id the window chooses, not by a chat, so the browser feature checks the chat a tab belongs to before it acts on the tab, and `working()` lists only the caller's tabs.
- **Per-user state, 2.4.** Settings files and `dataDir()` are per user (`<dir>/users/<hash>`, the local user keeping the folder it has), as `cacheDir()` and secrets are.
- **Still open.**
  - Every settings file is per user. Which ones an operator should set for everyone (the open question in section 4) is not decided, and no manifest flag exists for it yet.
  - Feature work in a chat's own folder on disk (workers' worktrees, review checkouts) is shared on a Single Hub process. Those folders move to the Compute Plane in 3.3.
