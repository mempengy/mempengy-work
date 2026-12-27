import type { Generated } from 'kysely';

export interface ComputeRuntimesTable {
  id: string;
  owner_id: Generated<string>;
  workspace_id: Generated<string>;
  label: string;
  secret_hash: string;
  created_at: number;
  last_seen_at: number | null;
}

export interface ComputeJoinTokensTable {
  id: string;
  owner_id: Generated<string>;
  workspace_id: Generated<string>;
  label: string;
  secret_hash: string;
  expires_at: number;
}

export interface ComputeTables {
  compute_runtimes: ComputeRuntimesTable;
  compute_join_tokens: ComputeJoinTokensTable;
}
