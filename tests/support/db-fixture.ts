import { storageRegistry } from '@mempengy/core/storage';
import type { FeatureDataSide } from '@mempengy/core/data/database/feature-data';
// Central in-memory database fixture for unit tests.
// Tests import from here instead of a specific DB driver so the test backend stays swappable.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DummyDriver, Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler } from 'kysely';
import { APP_OWNERSHIP, DOMAIN_MIGRATIONS, DOMAIN_SCHEMAS, type AppDatabase, type AppDb } from '@mempengy/core/domains';
import { OwnerScopePlugin } from '@mempengy/core/ownership';
import {
  createFeatureDb,
  type ColumnDef,
  type FeatureDb,
  type FullTextColumnDef,
  type FullTextIndexDef,
  type OpenFeatureDatabase,
  type SchemaDef
} from '@mempengy/core/storage';
import { sqliteCompiler, sqlitePrimitives } from '@mempengy/core/storage/providers/rdbms/sqlite/capabilities';
import { NodeSqliteDialect } from '@mempengy/core/storage/providers/rdbms/sqlite/dialect';
import { createSqliteFeatureOpener } from '@mempengy/core/storage/providers/rdbms/sqlite/features';

export type TestDb = DatabaseSync;

const compilerDb = new Kysely<unknown>({
  dialect: {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler()
  }
});

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function ftsValueExpr(entry: FullTextColumnDef): string {
  const ref = `NEW.${quoteIdent(entry.column)}`;
  const base = entry.jsonField ? `coalesce(json_extract(${ref}, ${quoteLiteral(`$.${entry.jsonField}`)}), '')` : `coalesce(${ref}, '')`;
  if (!entry.whenIn) {
    return base;
  }

  const values = entry.whenIn.values.map(quoteLiteral).join(', ');

  return `CASE WHEN NEW.${quoteIdent(entry.whenIn.column)} IN (${values}) THEN ${base} ELSE '' END`;
}

function fixtureColumnType(def: ColumnDef): 'text' | 'integer' | 'bigint' | 'blob' {
  switch (def.type) {
    case 'binary':
      return 'blob';
    case 'bigint':
      return 'bigint';
    case 'integer':
    case 'boolean':
    case 'autoId':
      return 'integer';
    default:
      return 'text';
  }
}

function compileSchemaForFixture(schema: SchemaDef): string[] {
  const statements: string[] = [];
  for (const [tableName, tableDef] of Object.entries(schema.tables)) {
    let query = compilerDb.schema.createTable(tableName).ifNotExists();
    for (const [colName, colDef] of Object.entries(tableDef.columns)) {
      if (colDef.type === 'autoId') {
        query = query.addColumn(colName, 'integer', (col) => col.primaryKey().autoIncrement());
      } else {
        query = query.addColumn(colName, fixtureColumnType(colDef), (col) => {
          let next = col;
          if (colDef.primaryKey) {
            next = next.primaryKey();
          }

          if (colDef.notNull) {
            next = next.notNull();
          }

          if (colDef.default !== undefined) {
            next = next.defaultTo(typeof colDef.default === 'boolean' ? (colDef.default ? 1 : 0) : colDef.default);
          }

          if (colDef.references) {
            next = next.references(`${colDef.references.table}.${colDef.references.column}`);
            if (colDef.references.onDelete) {
              next = next.onDelete(colDef.references.onDelete);
            }
          }

          return next;
        });
      }
    }

    if (tableDef.primaryKey?.length) {
      query = query.addPrimaryKeyConstraint(`${tableName}_pk`, [...tableDef.primaryKey] as never);
    }

    statements.push(query.compile().sql);

    for (const index of tableDef.indexes ?? []) {
      let idx = compilerDb.schema.createIndex(index.name).ifNotExists().on(tableName);
      if (index.unique) {
        idx = idx.unique();
      }

      idx = index.columns.length === 1 ? idx.column(index.columns[0]) : idx.columns([...index.columns]);
      statements.push(idx.compile().sql);
    }

    for (const ftIndex of tableDef.fullTextIndexes ?? []) {
      statements.push(...compileFtsSync(tableName, ftIndex));
    }
  }

  return statements;
}

function compileFtsSync(table: string, index: FullTextIndexDef): string[] {
  const cols = index.columns.map((entry) => (typeof entry === 'string' ? { column: entry } : entry));
  const ftsCols = cols.map((entry) => quoteIdent(entry.as ?? entry.column)).join(', ');
  const watched = [...new Set(cols.flatMap((entry) => (entry.whenIn ? [entry.column, entry.whenIn.column] : [entry.column])))].map(quoteIdent).join(', ');
  const values = cols.map(ftsValueExpr).join(', ');
  const idx = quoteIdent(index.name);
  const tbl = quoteIdent(table);

  return [
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${idx} USING fts5(${ftsCols}, tokenize = 'unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_ai`)} AFTER INSERT ON ${tbl} BEGIN INSERT INTO ${idx} (rowid, ${ftsCols}) VALUES (NEW.rowid, ${values}); END`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_au`)} AFTER UPDATE OF ${watched} ON ${tbl} BEGIN DELETE FROM ${idx} WHERE rowid = OLD.rowid; INSERT INTO ${idx} (rowid, ${ftsCols}) VALUES (NEW.rowid, ${values}); END`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_ad`)} AFTER DELETE ON ${tbl} BEGIN DELETE FROM ${idx} WHERE rowid = OLD.rowid; END`
  ];
}

/** Creates a raw in-memory (or file-backed) test database fixture. */
export function createTestDb(path = ':memory:'): TestDb {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  return new DatabaseSync(path);
}

/** Applies all core domain schemas synchronously onto a test `DatabaseSync` connection. */
export function migrateDatabase(raw: TestDb): void {
  raw.exec('BEGIN IMMEDIATE');
  try {
    for (const domain of DOMAIN_SCHEMAS) {
      for (const statement of compileSchemaForFixture(domain.schema)) {
        raw.exec(statement);
      }

      const table = `migrations_${domain.id}`;
      raw.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("name" varchar(255) not null primary key, "timestamp" varchar(255) not null)`);
      const spec = DOMAIN_MIGRATIONS.find((entry) => entry.id === domain.id);
      for (const name of Object.keys(spec?.migrations ?? {})) {
        raw.prepare(`INSERT OR IGNORE INTO "${table}" ("name", "timestamp") VALUES (?, ?)`).run(name, new Date().toISOString());
      }
    }

    raw.exec('COMMIT');
  } catch (error) {
    raw.exec('ROLLBACK');
    throw error;
  }
}

/** One handle for each connection, as the app has: two would not wait for each other's transactions. */
const wrapped = new WeakMap<TestDb, AppDb>();

/** Wraps a raw test `DatabaseSync` into an `AppDb` handle. */
export function wrapTestDb(raw: TestDb): AppDb {
  let handle = wrapped.get(raw);
  if (!handle) {
    // The same owner narrowing as the real database, so every test runs the way the Hub does.
    handle = Object.assign(new Kysely<AppDatabase>({ dialect: new NodeSqliteDialect(raw), plugins: [new OwnerScopePlugin(APP_OWNERSHIP.map)] }), {
      primitives: sqlitePrimitives,
      compiler: sqliteCompiler
    });
    wrapped.set(raw, handle);
  }

  return handle;
}

/** Wraps a feature's raw `DatabaseSync` into a `FeatureDb<Schema>`. */
export function wrapFeatureDatabase<Schema = unknown>(raw: TestDb): FeatureDb<Schema> {
  return createFeatureDb(new Kysely<Schema>({ dialect: new NodeSqliteDialect(raw) }));
}

/** Creates a migrated test database fixture returning `{ db, appDb }`. */
export function openTestDb(path = ':memory:') {
  const db = createTestDb(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = OFF');
  migrateDatabase(db);
  db.exec('PRAGMA foreign_keys = ON');

  return { db, appDb: wrapTestDb(db) };
}

/** Creates an in-memory migrated `FeatureDb<Schema>` fixture from a feature's declarative `SchemaDef`. */
export function openFeatureFixture<Schema = unknown>(schema: SchemaDef) {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const statement of compileSchemaForFixture(schema)) {
    raw.exec(statement);
  }

  return { raw, db: wrapFeatureDatabase<Schema>(raw) };
}

export function openFeatureDatabases(directory: string): OpenFeatureDatabase {
  return createSqliteFeatureOpener(directory);
}

/** What a feature's data half works with, for a test that makes one on a database of its own. */
export const dataSideOf = <Schema>(db: FeatureDb<Schema>): FeatureDataSide<Schema> => ({
  db,
  blobs: storageRegistry.createLazyBlobStore('memory:'),
  ownerId: 'local'
});
