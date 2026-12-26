import type { AppDb } from '../persistence';

export async function schemaVersionOf(db: AppDb): Promise<number> {
  const row = await db
    .selectFrom('_feature_migrations')
    .select((eb) => eb.fn.max('step').as('version'))
    .where('feature_id', '=', 'core')
    .executeTakeFirst();

  return Number(row?.version ?? 0);
}
