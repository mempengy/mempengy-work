import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { backfillThreadIdentity } from './thread-identity';

/** Where `drizzle-kit generate` writes the SQL. Bundled code may sit in `out/main/chunks/` instead of `out/main/`. */
function resolveMigrationsFolder(): string {
  const candidates = ['../../drizzle', '../../../drizzle'].map((relative) => fileURLToPath(new URL(relative, import.meta.url)));

  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

const MIGRATIONS_FOLDER = resolveMigrationsFolder();

/** Columns that were added by hand-written steps before Drizzle took over: databases made by an older build may lack them. */
const LEGACY_COLUMNS: [table: string, column: string, definition: string][] = [
  ['threads', 'project_id', 'TEXT'],
  ['threads', 'parent_thread_id', 'TEXT'],
  ['threads', 'workspace_id', 'TEXT'],
  ['comments', 'doc_id', 'INTEGER NOT NULL DEFAULT 0'],
  ['artifacts', 'kind', "TEXT NOT NULL DEFAULT 'doc'"]
];

const hasTable = (db: DatabaseSync, name: string) => !!db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name);
const columnsOf = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);

/**
 * A database made before Drizzle has its tables but no migration record. The baseline migration is written with IF NOT EXISTS,
 * so adopting it only needs the columns that older builds added later; the old version table is then dropped.
 */
function adoptLegacy(db: DatabaseSync) {
  if (hasTable(db, '__drizzle_migrations')) {
    return;
  }

  for (const [table, column, definition] of LEGACY_COLUMNS) {
    if (hasTable(db, table) && !columnsOf(db, table).includes(column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  db.exec('DROP TABLE IF EXISTS schema_versions');
}

/** Brings the tables up to date with the SQL in `drizzle/`. Run by every start; applied steps are skipped. */
export function migrateDatabase(db: DatabaseSync) {
  adoptLegacy(db);
  const database = drizzle({ client: db });
  migrate(database, { migrationsFolder: MIGRATIONS_FOLDER });
  // Ensure BlobStore columns exist during the Wave 4→5 transition before `migrations.ts` is deleted.
  for (const table of ['artifacts', 'artifact_versions']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((col) => col.name === 'blob_key')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN blob_key TEXT`);
    }
  }

  database.transaction((tx) => backfillThreadIdentity(tx));
}

/** Opens the app's database, up to date. Whoever opens it passes it to the stores, and closes it. */
export function openAppDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  migrateDatabase(db);
  db.exec('PRAGMA foreign_keys = ON');

  return db;
}

const instances = new WeakMap<DatabaseSync, ReturnType<typeof create>>();
const create = (db: DatabaseSync) => drizzle({ client: db });

/** The query builder for a database, one per connection. Tables are in `./schema`. */
export const orm = (db: DatabaseSync) => {
  let instance = instances.get(db);
  if (!instance) {
    instances.set(db, (instance = create(db)));
  }

  return instance;
};
