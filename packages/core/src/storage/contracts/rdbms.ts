import type { Compilable, Dialect, InsertQueryBuilder, InsertResult, Kysely, RawBuilder, Transaction } from 'kysely';
import type { ColumnDef, FullTextIndexDef, IndexDef, TableDef } from './schema';
import type { MigrationBuilder, NamedMigrations } from './migration';

export interface FullTextSearchTarget {
  /** Logical full-text index name declared in `TableDef.fullTextIndexes`. */
  indexName: string;
  /** SQL table alias in the enclosing query (e.g. `'threads'`, `'a'`, `'i'`). */
  tableAlias: string;
  /** Columns to match against when the engine evaluates full-text expressions inline. */
  columns: readonly RawBuilder<string>[];
}

/** Generic engine-specific SQL primitives. Zero domain table or column knowledge belongs here. */
export interface QueryPrimitives {
  /** Extracts a top-level string field from a JSON text column. */
  jsonExtract(column: RawBuilder<unknown>, key: string): RawBuilder<string | null>;
  /** Case-sensitive substring predicate on a text column. */
  substringContains(column: RawBuilder<unknown>, value: string): RawBuilder<boolean>;
  /** Full-text search predicate matching all query words (with prefix matching on the last or all words). */
  fullTextMatch(target: FullTextSearchTarget, query: string, options?: { prefixAll?: boolean }): RawBuilder<boolean> | null;
  /** Inserts a row and returns its generated numeric primary key on the same connection. */
  insertReturningId<DB, Table extends keyof DB>(db: Kysely<DB>, query: InsertQueryBuilder<DB, Table, InsertResult>): Promise<number>;
  /** Advances a sequence after importing explicit IDs (no-op on engines without explicit sequences). */
  syncSequence?<DB>(tx: Transaction<DB>, table: string, column: string): Promise<void>;
}

/** Provider-supplied DDL compiler turning DB-agnostic `MigrationBuilder` calls into Kysely queries. */
export interface SchemaCompiler {
  createMigrationBuilder(db: Kysely<unknown>): MigrationBuilder;
  createTable?(db: Kysely<unknown>, name: string, definition: TableDef): Promise<void>;
  addColumn?(db: Kysely<unknown>, table: string, column: string, definition: ColumnDef): Promise<void>;
  createIndex?(db: Kysely<unknown>, table: string, index: IndexDef): Promise<void>;
  dropIndex?(db: Kysely<unknown>, table: string, name: string): Promise<void>;
  createFullTextIndex(db: Kysely<unknown>, table: string, index: FullTextIndexDef): Promise<void>;
  dropFullTextIndex(db: Kysely<unknown>, table: string, name: string): Promise<void>;
}

/** Isolated database handle owned by a contrib feature. */
export interface FeatureDb<Schema = unknown> {
  readonly kysely: Kysely<Schema>;
  all<Row>(query: Compilable<Row>): Promise<Row[]>;
  first<Row>(query: Compilable<Row>): Promise<Row | undefined>;
  run(query: Compilable<unknown>): Promise<{ changes: number; insertId: number }>;
  transaction<Result>(work: (tx: Transaction<Schema>) => Promise<Result>): Promise<Result>;
  close(): Promise<void>;
}

export type OpenFeatureDatabase = <Schema>(featureId: string, migrations: NamedMigrations) => Promise<FeatureDb<Schema>>;

export interface DatabaseBackend {
  readonly dialect: Dialect;
  readonly primitives: QueryPrimitives;
  readonly compiler: SchemaCompiler;
  estimateDatabaseBytes?: () => number | Promise<number>;
  afterMigrations?: () => void | Promise<void>;
}

export type LibraryBackend = DatabaseBackend & {
  openFeature: OpenFeatureDatabase;
};

/** Typed application Kysely handle carrying engine-agnostic query primitives and DDL compiler. */
export type DatabaseHandle<Schema> = Kysely<Schema> & {
  readonly primitives: QueryPrimitives;
  readonly compiler: SchemaCompiler;
};

export interface RdbmsOpenOptions {
  /** Fallback local file path when opening the default RDBMS provider without an explicit URL. */
  defaultPath?: string;
  /** Directory for per-feature local database files when using a file-backed provider. */
  featureDir?: string;
}

/** Pluggable RDBMS provider registered inside `src/main/storage/providers/`. */
export interface RdbmsProvider {
  readonly id: string;
  readonly schemes: readonly string[];
  open(url: string, options?: RdbmsOpenOptions): Promise<LibraryBackend>;
  /** Wipes all persisted database state for this URL prior to opening (used by "Clear data"). */
  clear?(url: string, options?: RdbmsOpenOptions): Promise<void>;
}

export function createFeatureDb<Schema>(kysely: Kysely<Schema>): FeatureDb<Schema> {
  return {
    kysely,
    all: async (query) => {
      const result = await kysely.executeQuery(query);

      return result.rows;
    },
    first: async (query) => {
      const result = await kysely.executeQuery(query);

      return result.rows[0];
    },
    run: async (query) => {
      const result = await kysely.executeQuery(query);

      return { changes: Number(result.numAffectedRows ?? 0), insertId: Number(result.insertId ?? 0) };
    },
    transaction: (work) => kysely.transaction().execute(work),
    close: () => kysely.destroy()
  };
}
