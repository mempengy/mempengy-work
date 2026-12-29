// From the files that declare them, not the storage layer's index: a container sets features up and has no database.
export { createFeatureDb, type FeatureDb, type OpenFeatureDatabase } from '../storage/contracts/rdbms';
export type { NamedMigrations as FeatureMigrations } from '../storage/contracts/migration';
