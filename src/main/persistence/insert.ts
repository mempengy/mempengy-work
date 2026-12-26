import type { InsertQueryBuilder, InsertResult, Kysely, SelectExpression } from 'kysely';

/** Retrieve the generated key on the same connection as the insert. */
export async function insertWithId<DB, Table extends keyof DB>(db: Kysely<DB>, query: InsertQueryBuilder<DB, Table, InsertResult>): Promise<{ id: number }> {
  if (db.getExecutor().adapter.supportsReturning) {
    const row = await query.returning('id' as SelectExpression<DB, Table>).executeTakeFirstOrThrow();

    return { id: Number((row as { id: number }).id) };
  }

  const result = await query.executeTakeFirstOrThrow();
  if (result.insertId === undefined) {
    throw new Error('Database did not return the generated ID.');
  }

  return { id: Number(result.insertId) };
}
