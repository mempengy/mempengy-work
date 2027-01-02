export type ContainerLeaseState = 'starting' | 'joined' | 'ready' | 'ended';

export interface ContainerLeasesTable {
  owner_id: string;
  epoch: number;
  state: ContainerLeaseState;
  server_id: string;
  server_url: string;
  container_id: string;
  last_seen_at: number;
  running_chats: string | null;
}

export interface ContainerJoinTokensTable {
  token_hash: string;
  owner_id: string;
  epoch: number;
  expires_at: number;
}

export interface ContainerCredentialsTable {
  credential_hash: string;
  owner_id: string;
  epoch: number;
  container_id: string;
  created_at: number;
}

export interface ContainerWritesTable {
  owner_id: string;
  write_id: string;
  epoch: number;
  request_hash: string;
  answer: string;
  created_at: number;
}

export interface ContainerSubmissionsTable {
  owner_id: string;
  chat_id: string;
  submission_id: string;
  is_cancelled: number;
  seen_at: number;
}

export interface OAuthPendingStatesTable {
  state: string;
  owner_id: string;
  kind: 'connector' | 'provider' | 'git';
  mode: 'redirect' | 'device';
  target_id: string;
  payload_encrypted: string;
  interval_ms: number;
  next_poll_at: number;
  expires_at: number;
}

export interface ContainersTables {
  container_leases: ContainerLeasesTable;
  container_join_tokens: ContainerJoinTokensTable;
  container_credentials: ContainerCredentialsTable;
  container_writes: ContainerWritesTable;
  container_submissions: ContainerSubmissionsTable;
  oauth_pending_states: OAuthPendingStatesTable;
}
