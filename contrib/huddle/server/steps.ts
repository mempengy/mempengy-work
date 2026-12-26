import { compiledSqliteSteps } from './migrations';

export { buildMigrations as buildHuddleMigrations, migrations as huddleMigrations } from './migrations';

/** Compiled SQLite DDL steps derived from `contrib/huddle/server/migrations/`. */
export const HUDDLE_STEPS: readonly string[] = compiledSqliteSteps();
