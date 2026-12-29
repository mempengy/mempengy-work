import type { Generated } from 'kysely';

export interface ComputeRuntimesTable {
  id: string;
  owner_id: Generated<string>;
  workspace_id: Generated<string>;
  label: string;
  secret_hash: string;
  created_at: number;
  last_seen_at: number | null;
  node_id: Generated<string>;
  workspace_root: Generated<string>;
}

export interface ComputeJoinTokensTable {
  id: string;
  owner_id: Generated<string>;
  workspace_id: Generated<string>;
  label: string;
  secret_hash: string;
  expires_at: number;
}

export interface GitCredentialsTable {
  id: string;
  owner_id: Generated<string>;
  label: string;
  kind: string;
  host: string;
  path_prefix: Generated<string>;
  username: Generated<string>;
  secret: string;
  auto_approve: Generated<number>;
  needs_sign_in: Generated<number>;
  created_at: number;
}

export interface GitCredentialUsesTable {
  id: string;
  owner_id: Generated<string>;
  credential_id: Generated<string>;
  chat_id: string;
  host: string;
  method: string;
  path: string;
  outcome: string;
  status: number | null;
  created_at: number;
}

export interface ComputeIdentitiesTable {
  owner_id: string;
  groups: string;
  attributes: string;
  updated_at: number;
}

export interface ComputeTables {
  compute_allocations: { owner_id: string; workspace_id: string; generation: string; expires_at: number };
  compute_installations: { owner_id: string; revision: string; settings: string; manifest: string };
  compute_identities: ComputeIdentitiesTable;
  repo_credential_uses: GitCredentialUsesTable;
  repo_credentials: GitCredentialsTable;
  compute_runtimes: ComputeRuntimesTable;
  compute_join_tokens: ComputeJoinTokensTable;
}
