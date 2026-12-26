# Database migration plan

Keep SQLite as the default local backend. Select the backend once at startup and pass the same typed, asynchronous database interface to core stores, features, checkpoints and transfer. A new SQL backend should require an adapter, configuration and contract tests. A non-SQL database would need a separate repository implementation because stores currently use Kysely queries.

## Current implementation

- The desktop and server boot paths open one Kysely handle. The server accepts a `LibraryBackend` with a driver, schema capabilities, query implementations and a feature database factory. The default local backend keeps feature files separate.
- The core and all four features expose migration modules and factories. The local adapter compiles the original statement sequence for existing feature files. Core startup uses the Kysely migration history. Archive compatibility still reads the legacy core version from `_feature_migrations`.
- Checkpoint hydration, import and export use the shared handle. The local adapter owns the connection, search, thread ordering, JSON predicates and generated transcript IDs.
- `npm run check:database` runs on pull requests and pushes to main. The check scans declarations, aliases, parameters, properties, destructuring and exports. A dedicated SQLite module or an attached `/** SQLite-specific: ... */` comment identifies an exception. The check also rejects driver imports in shared production code and SQLite exports in the shared feature API. It checks both generated migrations and the generator.

## Running with a remote database

Set `PENGY_DATABASE_URL` for the server to a PostgreSQL or MySQL URL containing a database name. With the variable unset, the server uses the local adapter. The server stores workspace files, attachments, settings and blobs under its data directory. Use a dedicated database and data directory for each installation.

PostgreSQL uses one schema per feature. MySQL uses one database per feature, prefixed by the app database name. The database account needs permission to create these namespaces, migrate tables and indexes, and read and write data.

The host awaits setup, migration, import, export and shutdown. Feature code uses `await context.database(migrationModules)` and asynchronous Kysely operations. Inside `db.transaction(async (tx) => { ... })`, use the supplied transaction for every query. The huddle keeps a hydrated view for synchronous run hooks and serializes database writes. The host waits for pending writes after feature IPC and before closing the database.

## Verification

Use disposable test databases. The restart tests perform startup cleanup and the transfer test imports records in both directions. Supply `PENGY_TEST_POSTGRES` and `PENGY_TEST_MYSQL` as connection URLs and run `node --import tsx --test tests/main/remote-database.test.ts`. Each backend runs independently. The transfer test requires both.

The integration suite covers core and feature migrations, generated IDs, checkpoint upserts, search, rollback, server restart and two-way transfer. The tests ran on PostgreSQL 19.0 and MySQL 8.4.10 over Unix sockets.

## Operational limits

Use one server process per database. The huddle view and its ID counters are process-local. MySQL DDL can commit before a failed migration finishes, so inspect the schema before retrying an interrupted upgrade. Remote search uses different matching and ranking rules from the local full-text index. Test the specific database versions and collations used in deployment.
