import { sql } from 'kysely';
import { DOMAIN_MIGRATIONS, type AppDb } from '../domains';

/** Returns the total count of applied domain migrations as a monotonic schema version number. */
export async function schemaVersionOf(db: AppDb): Promise<number> {
  let total = 0;
  for (const domain of DOMAIN_MIGRATIONS) {
    const table = `migrations_${domain.id}`;
    try {
      const result = await sql<{ count: number | string }>`SELECT COUNT(*) AS count FROM ${sql.table(table)}`.execute(db);
      total += Number(result.rows[0]?.count ?? 0);
    } catch {
      // Table not yet created.
    }
  }

  return total;
}
