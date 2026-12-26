import { sql, type Kysely } from 'kysely';
import type { SqlDialect } from '../database';

export function rawStatements(dialect: SqlDialect): readonly string[] {
  return dialect.searchIndexes;
}

export function up(dialect: SqlDialect) {
  return async (db: Kysely<unknown>): Promise<void> => {
    for (const statement of rawStatements(dialect)) {
      await sql.raw(statement).execute(db);
    }
  };
}
