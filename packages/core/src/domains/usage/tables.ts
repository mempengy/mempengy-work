import type { Generated } from 'kysely';

export interface TokenUsageTable {
  id: Generated<number>;
  owner_id: Generated<string>;
  at: number;
  thread_id: string | null;
  provider: string;
  model: string;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  reported: number;
}

export interface BlobUsageTable {
  blob_key: string;
  owner_id: Generated<string>;
  scope: string;
  size: number;
  created_at: number;
}

export interface UsageTables {
  token_usage: TokenUsageTable;
  blob_usage: BlobUsageTable;
}
