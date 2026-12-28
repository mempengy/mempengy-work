# Hub tenancy

On a Hub every request runs **as a user**, and the data layer narrows what that request can see and change to that user's rows. A request that names nobody is the `local` user, which is how the single-user server and Desktop keep working unchanged: everything written before the Hub belongs to `local`.

## How it works

- **Who is asking.** The HTTP and WebSocket handlers call `runAsUser(user, …)`, which sets the owner for everything the request starts, however deep and however many `await`s later (`packages/core/src/ownership.ts`, `AsyncLocalStorage`). The owner is the Hub user ID, `<authenticatorId>:<subject>`.
- **Database.** `OwnerScopePlugin`, a Kysely plugin on the app database, rewrites every query. Which tables are owned is _derived from the declared schemas_: a table with an `owner_id` column is owned directly (threads, projects, workspaces, artifacts, comments, usage), and a table with a foreign key to an owned table is owned through it (items, versions, blocks, claims, and so on, to any depth).
  - Selects, updates and deletes gain `owner_id = ?` for each owned table they read, aliases and subqueries included. Joins keep the rule in `ON`, so a left join stays a left join.
  - Inserts into an owned table take the owner from the request, whatever the caller passed. An insert that cannot be attributed (`INSERT … SELECT`) is refused.
  - An upsert cannot overwrite another user's row that shares its key.
  - `runUnscoped(…)` switches the rule off for system work, such as the start-up sweep that ends interrupted runs for every user.
  - A test fails if a new table is neither owned nor listed as exempt, so a table cannot be added without deciding whose it is.
- **Blobs.** `scopeBlobsToOwner` stamps every object with its owner and answers as "not found" for anyone else's key.
- **Chats.** A live chat remembers its owner. Only the owner can open, drive, stop or watch it, deltas go to the owner's windows only, and the handlers that act on a chat by id check ownership first.
- **Events.** A WebSocket client registers with its user. Anything broadcast while acting for a user reaches that user's clients only; system broadcasts reach everyone.
- **Per-user stores.** Settings (including provider keys) and connectors (with their sign-in tokens) are opened per user under `<config>/users/<hash>/`, `local` keeping the config directory itself. Built agents are cached per user, and so are provider usage limits.
- **Keys.** Desktop-shared (BYOK) keys are held in memory per chat, only for the turn they were sent with, and are never written to a database. A chat is the key's scope, and a person can only send one for a chat they own.

## Known gaps

- **Postgres row-level security** is not added yet. The application-level rule above is the only line of defence, and it is tested with the plugin on. RLS needs the user set per transaction (`set_config`) and policies on the owned tables, and a test run against a real Postgres.
- **`lg_checkpoints` and `lg_writes`** hold the agent's saved graph state keyed by chat ID alone and have no owner of their own. They are reached only by a run, which starts only after the chat was found to be the caller's. They are exempt from the per-query rule on purpose.
- **Child inserts** are not checked against their parent. Inserting an `items` row with another user's thread ID is blocked only because every path that does it opens the chat first.
- **Features** (their databases, settings, secrets, caches, chat arguments) are covered in [hub-tenancy-features.md](hub-tenancy-features.md).
- **Plugins, user skills, snapshots and workspace folders on disk** are still shared. Workspace folders move to the Compute Plane in 3.3, where each run gets its own volume.
- **Raw SQL** (`sql` templates) bypasses the plugin. None touches an owned table today; review any that is added.
- **Several Hub replicas:** sessions, pairing codes, chat changes and who runs a chat are shared through Postgres (see "Step 8 as built" in the Stage 3 spike). Per-user stores and the chats' cache are announced to the other servers, which read them again; they must share the data folder.
