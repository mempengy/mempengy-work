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
  auth_method: Generated<string>;
  base_url: Generated<string>;
  account: Generated<string>;
  refresh_token: Generated<string>;
  expires_at: number | null;
  scopes: Generated<string>;
  client_id: Generated<string>;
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

export interface GitServersTable {
  id: string;
  owner_id: Generated<string>;
  provider_id: string;
  base_url: string;
  host: string;
  label: string;
  client_id: Generated<string>;
  created_at: number;
}

export interface GitAccountsTable {
  id: string;
  owner_id: Generated<string>;
  server_id: string;
  label: string;
  method: string;
  username: Generated<string>;
  secret: string;
  refresh_token: Generated<string>;
  expires_at: number | null;
  client_id: Generated<string>;
  identity: Generated<string>;
  scopes: Generated<string>;
  path_prefix: Generated<string>;
  auto_approve: Generated<number>;
  needs_sign_in: Generated<number>;
  created_at: number;
}

export interface GitAccountUsesTable {
  id: string;
  owner_id: Generated<string>;
  account_id: Generated<string>;
  chat_id: Generated<string>;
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
  compute_identities: ComputeIdentitiesTable;
  repo_credential_uses: GitCredentialUsesTable;
  repo_credentials: GitCredentialsTable;
  git_servers: GitServersTable;
  git_accounts: GitAccountsTable;
  git_account_uses: GitAccountUsesTable;
  compute_runtimes: ComputeRuntimesTable;
  compute_join_tokens: ComputeJoinTokensTable;
}
