import { compiledSqliteSteps } from './migrations';

export { buildMigrations, migrations as workerMigrations } from './migrations';

/** Compiled SQLite DDL steps derived from `contrib/worker/server/migrations/`. */
export const WORKER_STEPS: readonly string[] = compiledSqliteSteps();
