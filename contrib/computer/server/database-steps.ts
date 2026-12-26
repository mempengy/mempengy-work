import { compiledSqliteSteps } from './migrations';

export { buildMigrations, migrations as computerMigrations } from './migrations';

/** Compiled SQLite DDL steps derived from `contrib/computer/server/migrations/`. */
export const COMPUTER_STEPS: readonly string[] = compiledSqliteSteps();
