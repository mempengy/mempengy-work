import type { Compilable, Kysely } from 'kysely';
import type { SqlDialect } from './database';

export type ColumnType = 'text' | 'integer' | 'bigint' | 'binary' | 'autoId';

export interface ForeignKeyDef {
  table: string;
  column: string;
  onDelete?: 'cascade' | 'set null' | 'restrict';
}

export interface ColumnDef {
  type: ColumnType;
  primaryKey?: boolean;
  notNull?: boolean;
  default?: string | number;
  references?: ForeignKeyDef;
}

export interface IndexDef {
  name: string;
  columns: readonly string[];
  unique?: boolean;
}

export interface TableDef {
  columns: Record<string, ColumnDef>;
  /** Composite primary key columns (when not using a single-column primaryKey). */
  primaryKey?: readonly string[];
  indexes?: readonly IndexDef[];
}

export interface SchemaDef {
  tables: Record<string, TableDef>;
}

/** Ergonomic column helpers for Django-style declarative schemas. */
export const col = {
  text: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'text', ...options }),
  integer: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'integer', ...options }),
  bigint: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'bigint', ...options }),
  binary: (options: Omit<ColumnDef, 'type'> = {}): ColumnDef => ({ type: 'binary', ...options }),
  autoId: (): ColumnDef => ({ type: 'autoId', primaryKey: true })
};

/** Defines a declarative database schema that `npm run make:migration` diffs to generate Kysely migrations. */
export const defineSchema = (tables: Record<string, TableDef>): SchemaDef => ({ tables });

export interface MigrationModule {
  builders?: (db: Kysely<unknown>, dialect: SqlDialect) => Compilable<unknown>[];
  rawStatements?: (dialect: SqlDialect) => readonly string[];
  up: (dialect: SqlDialect) => (db: Kysely<unknown>) => Promise<void>;
  down?: (dialect: SqlDialect) => (db: Kysely<unknown>) => Promise<void>;
}
