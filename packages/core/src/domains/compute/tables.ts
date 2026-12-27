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

export interface ComputeTables {
  compute_runtimes: ComputeRuntimesTable;
}
