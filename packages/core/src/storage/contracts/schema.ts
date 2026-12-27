export type ColumnType = 'string' | 'text' | 'integer' | 'bigint' | 'boolean' | 'json' | 'binary' | 'autoId';

export interface ForeignKeyDef {
  table: string;
  column: string;
  onDelete?: 'cascade' | 'set null' | 'restrict';
}

export interface ColumnDef {
  type: ColumnType;
  /** Maximum character length for `string` columns (defaults to 191 for cross-DB index safety). */
  length?: number;
  primaryKey?: boolean;
  notNull?: boolean;
  default?: string | number | boolean;
  references?: ForeignKeyDef;
}

export interface IndexDef {
  name: string;
  columns: readonly string[];
  unique?: boolean;
}

export interface FullTextColumnDef {
  column: string;
  /** Optional alias inside the full-text index (defaults to `column`). */
  as?: string;
  /** Only index this column when `whenIn.column` has one of `whenIn.values`; otherwise index empty text. */
  whenIn?: { column: string; values: readonly string[] };
  /** Extract a top-level string field from a JSON text column. */
  jsonField?: string;
}

export interface FullTextIndexDef {
  name: string;
  columns: readonly (string | FullTextColumnDef)[];
}

export interface TableDef {
  columns: Record<string, ColumnDef>;
  /** Composite primary key columns (when not using a single-column primaryKey). */
  primaryKey?: readonly string[];
  indexes?: readonly IndexDef[];
  fullTextIndexes?: readonly FullTextIndexDef[];
  /**
   * A feature table that holds nothing of any user's (a catalogue the whole deployment shares). Every other table of a feature belongs to
   * whoever wrote the row, and each user sees only their own.
   */
  shared?: true;
}

export interface SchemaDef {
  tables: Record<string, TableDef>;
}

/** Ergonomic column helpers for DB-agnostic declarative schemas. */
export const col = {
  /** Bounded, index-safe string column (VARCHAR(length) on MySQL/Postgres, TEXT on SQLite). */
  string: (length = 191, options: Omit<ColumnDef, 'type' | 'length'> = {}): ColumnDef => ({ type: 'string', length, ...options }),
  /** Unbounded text body (LONGTEXT on MySQL, TEXT on Postgres/SQLite). */
  text: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'text', ...options }),
  integer: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'integer', ...options }),
  bigint: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'bigint', ...options }),
  boolean: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'boolean', ...options }),
  json: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'json', ...options }),
  binary: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'binary', ...options }),
  autoId: (): ColumnDef => ({ type: 'autoId', primaryKey: true })
};

/** Defines a declarative database schema that `npm run make:migration` diffs to generate DB-agnostic migrations. */
export const defineSchema = (tables: Record<string, TableDef>): SchemaDef => ({ tables });
