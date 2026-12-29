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
  /** The feature's own share of {@link DatabaseBackend.enforceRowSecurity}, on its schema. */
  enforceRowSecurity?(rules: RowSecurityRules): Promise<RowSecurityReport>;
  all<Row>(query: Compilable<Row>): Promise<Row[]>;
  first<Row>(query: Compilable<Row>): Promise<Row | undefined>;
  run(query: Compilable<unknown>): Promise<{ changes: number; insertId: number }>;
  transaction<Result>(work: (tx: Transaction<Schema>) => Promise<Result>): Promise<Result>;
  close(): Promise<void>;
}

export type OpenFeatureDatabase = <Schema>(featureId: string, migrations: NamedMigrations) => Promise<FeatureDb<Schema>>;

/** How a table is tied to a user: it has an owner column, or it points at a row that does. The same shape as `OwnershipMap`. */
export type RowSecurityRules = Record<string, { kind: 'owner'; column: string } | { kind: 'child'; column: string; parent: string; parentColumn: string }>;

/** What a database engine did to keep one user's rows from another, and whether the connection can get around it. */
export interface RowSecurityReport {
  /** How many tables the engine now narrows to the asking user's rows. */
  tables: number;
  /** The database role this process connects as. */
  role: string;
  /** True when that role skips row security (a superuser, or one with BYPASSRLS), so the rules protect nothing. */
  bypasses: boolean;
}

/** Messages between the processes that share one database: a name, a short text, and everyone listening on the name hears it. */
export interface Notifications {
  /** `channel` is a lowercase name of letters, digits and underscores. A payload is at most `maxPayloadBytes` bytes. */
  publish(channel: string, payload: string): Promise<void>;
  /** Calls `listener` for each message on the channel, from this process too. Reconnects by itself. Returns how to stop. */
  subscribe(channel: string, listener: (payload: string) => void): () => void;
  readonly maxPayloadBytes: number;
  close(): Promise<void>;
}

export interface DatabaseBackend {
  /** What carries messages between processes on this database. Engines that are one process's own leave it out. */
  readonly notifications?: Notifications;
  readonly dialect: Dialect;
  /**
   * Runs `work` in one transaction of `db`, a handle on `dialect`, that all it does on this database joins (`storage/transactions.ts`).
   * An engine that cannot do this leaves it out.
   */
  readonly runJoined?: <Result>(db: Kysely<never>, work: () => Promise<Result>) => Promise<Result>;
  readonly primitives: QueryPrimitives;
  readonly compiler: SchemaCompiler;
  estimateDatabaseBytes?: () => number | Promise<number>;
  afterMigrations?: () => void | Promise<void>;
  /**
   * Has the database itself keep each user to their own rows, as a second line behind the query rule. Engines without the feature leave
   * this out. Runs on the current schema of `db`, after the tables and their owner columns exist.
   */
  enforceRowSecurity?: (db: Kysely<unknown>, rules: RowSecurityRules) => Promise<RowSecurityReport>;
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

export function createFeatureDb<Schema>(kysely: Kysely<Schema>, enforceRowSecurity?: FeatureDb<Schema>['enforceRowSecurity']): FeatureDb<Schema> {
  return {
    kysely,
    ...(enforceRowSecurity ? { enforceRowSecurity } : {}),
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
