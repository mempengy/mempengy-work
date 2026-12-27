# Storage & Database Migration Architecture

Keep SQLite and local filesystem blobs as the default local providers. Select RDBMS and Blob providers once at startup via `StorageRegistry` (`packages/core/src/storage/registry.ts`) and pass the same typed, asynchronous database handle (`AppDb`) and scoped `BlobStore` to core domains, features, checkpoints, and transfer. Onboarding a new RDBMS or Blob provider only requires adding a folder under `packages/core/src/storage/providers/{rdbms,blob}/<name>/` and registering it in `packages/core/src/storage/providers/index.ts`.

## Current implementation

- **Pluggable storage providers (`packages/core/src/storage/`):**
  - `contracts/`: pure interfaces for `RdbmsProvider`, `BlobProvider`, `BlobStore` (with `.scope(namespace)`), `QueryPrimitives`, `SchemaCompiler`, `MigrationBuilder`, and `SchemaDef` (`col.string`, `col.text`, `col.integer`, `col.bigint`, `col.boolean`, `col.json`, `col.binary`, `col.autoId`, and declarative `fullTextIndexes`).
  - `providers/rdbms/{sqlite,postgres,mysql}/`: self-contained adapters (with `pg` and `mysql2` lazy-loaded on open). Providers contain zero domain table or column names.
  - `providers/blob/{local,memory}/`: scoped filesystem and in-memory blob stores.
- **Feature-owned, DB-agnostic migrations:**
  - Core tables are split across 6 domains under `packages/core/src/domains/{workspaces,threads,artifacts,comments,checkpoints,usage}/`, each owning its `schema.ts`, `tables.ts`, and `migrations/` with its own Kysely migration table (`migrations_<domain>`).
  - Contrib features (`code-review`, `computer`, `huddle`, `visuals`, `worker`) each own `packages/features/src/<id>/server/schema.ts` and `packages/features/src/<id>/server/migrations/`.
  - `npm run make:migration` discovers all `packages/core/src/domains/*/schema.ts` and `packages/features/src/*/server/schema.ts` targets uniformly and emits dialect-free `MigrationBuilder` files and `migrations: NamedMigrations` barrels.
- **Boundary enforcement (`npm run check:database`):**
  - Enforces that `node:sqlite`, `pg`, and `mysql2` are imported only inside their respective provider folders.
  - Rejects concrete storage provider imports outside `packages/core/src/storage/providers/` (and `tests/support/db-fixture.ts`).
  - Rejects domain table/column names inside `packages/core/src/storage/providers/` and raw SQL / dialect references inside migration files.

## Running with remote storage

Set `PENGY_DATABASE_URL` for the server to a PostgreSQL or MySQL URL containing a database name, and optionally `PENGY_BLOB_URL` for a blob provider URL. With either variable unset, the server defaults to local SQLite and local filesystem blobs under its data directory.

PostgreSQL uses one schema per contrib feature (`contrib_<id>`). MySQL uses one database per contrib feature (`<db>_contrib_<id>`). The database account needs permission to create these namespaces, migrate tables and indexes, and read and write data.

The host awaits setup, migration, import, export, and shutdown. Feature code uses `await context.database<Schema>(migrations)` for relational tables and `context.blobs` for binary objects. Inside `db.transaction(async (tx) => { ... })`, use the supplied transaction for every query. The huddle keeps a hydrated view for synchronous run hooks and serializes database writes. The host waits for pending writes after feature IPC and before closing the database.

## Verification

Use disposable test databases. Supply `PENGY_TEST_POSTGRES` and `PENGY_TEST_MYSQL` as connection URLs and run `node --import tsx --test tests/main/remote-database.test.ts`. Each backend runs independently; the transfer test requires both.

The integration suite covers domain and feature migrations, generated IDs, checkpoint upserts, search, rollback, server restart, and two-way transfer.

## Operational limits

Use one server process per database. The huddle view and its ID counters are process-local. MySQL DDL can commit before a failed migration finishes, so inspect the schema before retrying an interrupted upgrade. Remote search uses different matching and ranking rules from the local SQLite FTS5 index. Test the specific database versions and collations used in deployment.
