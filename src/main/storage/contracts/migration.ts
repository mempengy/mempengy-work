import type { ColumnDef, FullTextIndexDef, IndexDef, TableDef } from './schema';

/**
 * DB-agnostic migration builder passed to every feature and domain migration file.
 * Concrete RDBMS providers compile each operation into their native DDL.
 */
export interface MigrationBuilder {
  createTable(name: string, definition: TableDef): Promise<void>;
  dropTable(name: string): Promise<void>;
  addColumn(table: string, column: string, definition: ColumnDef): Promise<void>;
  dropColumn(table: string, column: string): Promise<void>;
  createIndex(table: string, index: IndexDef): Promise<void>;
  dropIndex(table: string, name: string): Promise<void>;
  createFullTextIndex(table: string, index: FullTextIndexDef): Promise<void>;
  dropFullTextIndex(table: string, name: string): Promise<void>;
}

/** A single DB-agnostic migration module owned by a domain or contrib feature. */
export interface MigrationFile {
  up(migration: MigrationBuilder): Promise<void>;
  down?(migration: MigrationBuilder): Promise<void>;
}

/** Ordered, named map of migrations (keys like `'0001_initial'`, `'0002_add_index'`). */
export type NamedMigrations = Readonly<Record<string, MigrationFile>>;
