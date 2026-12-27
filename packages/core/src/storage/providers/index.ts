import type { BlobProvider } from '../contracts/blob';
import type { RdbmsProvider } from '../contracts/rdbms';
import { LocalBlobProvider } from './blob/local';
import { MemoryBlobProvider } from './blob/memory';
import { S3BlobProvider } from './blob/s3';
import { MysqlProvider } from './rdbms/mysql';
import { PostgresProvider } from './rdbms/postgres';
import { SqliteProvider } from './rdbms/sqlite';

export const DEFAULT_RDBMS_SCHEME = 'sqlite:';
export const DEFAULT_BLOB_SCHEME = 'file:';

/**
 * Built-in RDBMS providers.
 * To onboard a new RDBMS provider, add its folder under `providers/rdbms/<name>/` and register it here.
 */
export function createBuiltinRdbmsProviders(): RdbmsProvider[] {
  return [new SqliteProvider(), new PostgresProvider(), new MysqlProvider()];
}

/**
 * Built-in Blob storage providers.
 * To onboard a new blob provider, add its folder under `providers/blob/<name>/` and register it here.
 */
export function createBuiltinBlobProviders(): BlobProvider[] {
  return [new LocalBlobProvider(), new MemoryBlobProvider(), new S3BlobProvider()];
}
