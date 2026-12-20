import type { DatabaseSync } from 'node:sqlite'

/** One change to a store's tables. Steps are numbered by position and run once, in order. Never edit a step that has shipped: add a new one. */
export type Migration = (db: DatabaseSync) => void

/**
 * Brings one store's tables up to date. Stores share a database but not a version, so each is tracked by name.
 * A database from before versioning has no record: the first step of every store is written to be safe on tables that already exist.
 */
export function migrate(db: DatabaseSync, store: string, steps: Migration[]) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL)')
  const row = db.prepare('SELECT version FROM schema_versions WHERE store = ?').get(store) as { version: number } | undefined
  const from = row?.version ?? 0
  if (from > steps.length) throw new Error(`The database was made by a newer version of Pengy (${store} is at ${from}, this version knows ${steps.length}).`)
  for (let v = from; v < steps.length; v++) {
    steps[v](db)
    db.prepare('INSERT INTO schema_versions (store, version) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET version = excluded.version').run(store, v + 1)
  }
}

export const columnsOf = (db: DatabaseSync, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)

/** Add a column unless the table has it. */
export function addColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  if (!columnsOf(db, table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}
