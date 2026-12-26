import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { CompiledQuery, Compilable } from 'kysely';

/**
 * Executes a Kysely-compiled query synchronously against the underlying SQLite `DatabaseSync` handle.
 * This keeps Huddle's existing synchronous store API intact while ensuring 100% of queries are built
 * through Kysely (`HuddleDatabase`) with zero handwritten SQL.
 */
export function execAll<Row>(rawDb: DatabaseSync, query: Compilable<Row>): Row[] {
  const compiled: CompiledQuery<Row> = query.compile();
  const params = compiled.parameters.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)) as SQLInputValue[];
  const rows = rawDb.prepare(compiled.sql).all(...params) as Row[];

  return rows.map((row) => ({ ...row }));
}

export function execFirst<Row>(rawDb: DatabaseSync, query: Compilable<Row>): Row | undefined {
  return execAll(rawDb, query)[0];
}

export function execRun(rawDb: DatabaseSync, query: Compilable<unknown>): { changes: number; lastInsertRowid: number } {
  const compiled = query.compile();
  const params = compiled.parameters.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)) as SQLInputValue[];
  const result = rawDb.prepare(compiled.sql).run(...params);

  return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid ?? 0) };
}

export function execTransaction<T>(rawDb: DatabaseSync, work: () => T): T {
  rawDb.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    rawDb.exec('COMMIT');

    return result;
  } catch (error) {
    rawDb.exec('ROLLBACK');
    throw error;
  }
}
