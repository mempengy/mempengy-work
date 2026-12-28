export type { BlobMeta, BlobOpenOptions, BlobProvider, BlobRecord, BlobStore } from './contracts/blob';
export type { MigrationBuilder, MigrationFile, NamedMigrations } from './contracts/migration';
export {
  createFeatureDb,
  type DatabaseBackend,
  type DatabaseHandle,
  type FeatureDb,
  type FullTextSearchTarget,
  type LibraryBackend,
  type Notifications,
  type OpenFeatureDatabase,
  type QueryPrimitives,
  type RdbmsOpenOptions,
  type RdbmsProvider,
  type SchemaCompiler
} from './contracts/rdbms';
export {
  col,
  defineSchema,
  type ColumnDef,
  type ColumnType,
  type ForeignKeyDef,
  type FullTextColumnDef,
  type FullTextIndexDef,
  type IndexDef,
  type SchemaDef,
  type TableDef
} from './contracts/schema';
export { buildSearchSnippet, insertReturningId, searchWords } from './helpers';
export { compileNamedMigrations, inMemoryMigrationProvider, runNamedMigrations, type MigrationMap, type RunMigrationsOptions } from './migrator';
export { isDatabaseReady, probeBlobStore, probeDatabase, type DatabaseProbe } from './probe';
export { openDatabaseHandle, storageRegistry, StorageRegistry, type DomainMigrationSpec, type StorageRegistryOptions } from './registry';
export { createSchemaCompiler, type ColumnTypeMapper } from './schema-compiler';
