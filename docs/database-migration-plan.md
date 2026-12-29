# Storage & Database Migration Architecture

Keep SQLite and local filesystem blobs as the default local providers. Select RDBMS and Blob providers once at startup via `StorageRegistry` (`packages/core/src/storage/registry.ts`) and pass the same typed, asynchronous database handle (`AppDb`) and scoped `BlobStore` to core domains, features, checkpoints, and transfer. Onboarding a new RDBMS or Blob provider only requires adding a folder under `packages/core/src/storage/providers/{rdbms,blob}/<name>/` and registering it in `packages/core/src/storage/providers/index.ts`.

## Current implementation

- **Pluggable storage providers (`packages/core/src/storage/`):**
  - `contracts/`: pure interfaces for `RdbmsProvider`, `BlobProvider`, `BlobStore` (with `.scope(namespace)`), `QueryPrimitives`, `SchemaCompiler`, `MigrationBuilder`, and `SchemaDef` (`col.string`, `col.text`, `col.integer`, `col.bigint`, `col.boolean`, `col.json`, `col.binary`, `col.autoId`, and declarative `fullTextIndexes`).
  - `providers/rdbms/{sqlite,postgres,mysql}/`: self-contained adapters (with `pg` and `mysql2` lazy-loaded on open). Providers contain zero domain table or column names.
  - `providers/blob/{local,memory}/`: scoped filesystem and in-memory blob stores.
- **Feature-owned, DB-agnostic migrations:**
  - Core tables are split across 6 domains under `packages/core/src/domains/{workspaces,threads,artifacts,comments,checkpoints,usage}/`, each owning its `schema.ts`, `tables.ts`, and `migrations/` with its own Kysely migration table (`migrations_<domain>`).
  - Contrib features (`code-review`, `computer`, `huddle`, `visuals`, `worker`) each own `packages/features/src/<id>/data/schema.ts` and `packages/features/src/<id>/data/migrations/`.
  - `npm run make:migration` discovers all `packages/core/src/domains/*/schema.ts` and `packages/features/src/*/data/schema.ts` targets uniformly and emits dialect-free `MigrationBuilder` files and `migrations: NamedMigrations` barrels.
- **Boundary enforcement (`npm run check:database`):**
  - Enforces that `node:sqlite`, `pg`, and `mysql2` are imported only inside their respective provider folders.
  - Rejects concrete storage provider imports outside `packages/core/src/storage/providers/` (and `tests/support/db-fixture.ts`).
  - Rejects domain table/column names inside `packages/core/src/storage/providers/` and raw SQL / dialect references inside migration files.

## Running with remote storage

Set `PENGY_DATABASE_URL` for the server to a PostgreSQL or MySQL URL containing a database name, and optionally `PENGY_BLOB_URL` for a blob provider URL. With either variable unset, the server defaults to local SQLite and local filesystem blobs under its data directory.

PostgreSQL uses one schema per contrib feature (`contrib_<id>`). MySQL uses one database per contrib feature (`<db>_contrib_<id>`). The database account needs permission to create these namespaces, migrate tables and indexes, and read and write data.

The host awaits setup, migration, import, export, and shutdown. A feature's data half (`data/`) is given the database for relational tables and the blob store for binary objects; its working half calls typed operations. Inside `db.transaction(async (tx) => { ... })`, use the supplied transaction for every query. The huddle keeps a hydrated view for synchronous run hooks and serializes its writes. The host waits for pending writes after feature IPC and before closing the database.

## Row-level security

On PostgreSQL every table that belongs to a user has row-level security, as a second line behind the query rule in `ownership.ts`. At start-up, after migrations, the server turns it on and forces it (so the table owner is held to it too) for each table in the ownership map, including each feature's own schema. Each connection is told who is asking when it leaves the pool (`app.owner_id`, and `app.unscoped` for work that deliberately sees every user), and the policies read only those settings. A transaction keeps the connection it began on. Migrations run unscoped.

Connect as a role that is not a superuser and does not have `BYPASSRLS`; either skips every policy. The server logs a warning at start when its role does, and `appDb.rowSecurity.bypasses` carries the same fact for a later `doctor` check. The agent's checkpoint tables have no owner of their own and are left out, as they are of the query rule.

## Verification

Use disposable test databases. Supply `PENGY_TEST_POSTGRES` and `PENGY_TEST_MYSQL` as connection URLs (for row security the PostgreSQL role must not be a superuser; `PENGY_TEST_POSTGRES_SUPER` is a superuser's URL on another database, for the test that a bypassing role is reported) and run `node --import tsx --test tests/main/remote-database.test.ts`. Each backend runs independently; the transfer test requires both.

The integration suite covers domain and feature migrations, generated IDs, checkpoint upserts, search, rollback, server restart, and two-way transfer.

## Operational limits

Use one server process per database. The huddle view and its ID counters are process-local. MySQL DDL can commit before a failed migration finishes, so inspect the schema before retrying an interrupted upgrade. Remote search uses different matching and ranking rules from the local SQLite FTS5 index. Test the specific database versions and collations used in deployment.
