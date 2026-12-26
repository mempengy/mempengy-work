import type { Generated } from 'kysely';
import type { PermissionMode, ThreadMode } from '../../shared/events';
import type { ThreadKind } from '../../shared/thread-kinds';

export type { ThreadKind };
export type TitleSource = 'default' | 'provisional' | 'generated' | 'user';

export interface WorkspacesTable {
  id: string;
  owner_id: Generated<string>;
  name: string;
  created_at: number;
}

export interface ProjectsTable {
  id: string;
  owner_id: Generated<string>;
  workspace_id: string;
  name: string;
  instructions: Generated<string>;
  folder_path: string | null;
  extra_folders: Generated<string>;
  mode: Generated<ThreadMode>;
  allowed_commands: Generated<string>;
  created_at: number;
}

export interface ThreadsTable {
  id: string;
  owner_id: Generated<string>;
  title: string;
  title_source: TitleSource | null;
  kind: ThreadKind | null;
  workspace: string | null;
  model: string;
  created_at: number;
  updated_at: number;
  project_id: string | null;
  parent_thread_id: string | null;
  workspace_id: string | null;
  mode: Generated<ThreadMode>;
  plan: Generated<number>;
  permission: PermissionMode | null;
  sandbox: number | null;
}

export interface ItemsTable {
  id: Generated<number>;
  thread_id: string;
  kind: string;
  json: string;
  at: number;
}

export interface ThreadMetaTable {
  thread_id: string;
  queue: string | null;
  usage: string | null;
}

export interface ChatModesTable {
  thread_id: string;
  feature: string;
}

export interface SideChatsTable {
  thread_id: string;
  source_type: string;
  source_label: string;
  quote: string;
}

export interface ArtifactsTable {
  id: Generated<number>;
  owner_id: Generated<string>;
  thread_id: string;
  title: string;
  markdown: string;
  version: number;
  revision: Generated<number>;
  updated_at: number;
  user_edited: Generated<number>;
  kind: Generated<string>;
  blob_key: string | null;
  format: string | null;
  actor: Generated<string>;
  created_at: number | null;
  author: string | null;
  author_name: string | null;
  editor: string | null;
  editor_name: string | null;
}

export interface ArtifactVersionsTable {
  id: Generated<number>;
  doc_id: number;
  version: number;
  title: string;
  markdown: string;
  blob_key: string | null;
  at: number;
  actor: Generated<string>;
}

export interface CommentsTable {
  id: Generated<number>;
  owner_id: Generated<string>;
  thread_id: string;
  parent_id: number | null;
  quote: Generated<string>;
  anchor: string | null;
  original_quote: string | null;
  pin: string | null;
  block_ids: string | null;
  block_text: string | null;
  body: string;
  author: string;
  resolved: Generated<number>;
  created_at: number;
  doc_id: Generated<number>;
}

export interface LgCheckpointsTable {
  thread: string;
  ns: string;
  id: string;
  checkpoint: Uint8Array;
  metadata: Uint8Array;
  parent: string | null;
}

export interface LgWritesTable {
  thread: string;
  ns: string;
  checkpoint_id: string;
  task_id: string;
  idx: number;
  channel: string;
  value: Uint8Array;
  path: string;
}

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

export interface DocBlocksTable {
  id: string;
  artifact_id: number;
  position: string;
  text: string;
  tight: Generated<number>;
  changed_in: Generated<number>;
}

export interface DocBlockVersionsTable {
  id: Generated<number>;
  version_id: number;
  block_id: string;
  position: number;
  text: string;
  tight: Generated<number>;
}

export interface ArtifactClaimWaitsTable {
  id: Generated<number>;
  artifact_id: number;
  part: string;
  block_id: Generated<string>;
  actor: string;
}

export interface ArtifactClaimsTable {
  id: Generated<number>;
  artifact_id: number;
  part: string;
  block_id: Generated<string>;
  actor: string;
  expires_at: number;
}

export interface BlobsTable {
  key: string;
  owner_id: Generated<string>;
  content_type: string;
  filename: string | null;
  size: number;
  created_at: number;
}

export interface FeatureMigrationsTable {
  feature_id: string;
  step: number;
  applied_at: number;
}

/** Shared application tables. Each backend supplies its own column types and indexes. */
export interface AppDatabase {
  workspaces: WorkspacesTable;
  projects: ProjectsTable;
  threads: ThreadsTable;
  items: ItemsTable;
  thread_meta: ThreadMetaTable;
  chat_modes: ChatModesTable;
  side_chats: SideChatsTable;
  artifacts: ArtifactsTable;
  artifact_versions: ArtifactVersionsTable;
  comments: CommentsTable;
  lg_checkpoints: LgCheckpointsTable;
  lg_writes: LgWritesTable;
  token_usage: TokenUsageTable;
  doc_blocks: DocBlocksTable;
  doc_block_versions: DocBlockVersionsTable;
  artifact_claim_waits: ArtifactClaimWaitsTable;
  artifact_claims: ArtifactClaimsTable;
  blobs: BlobsTable;
  _feature_migrations: FeatureMigrationsTable;
}
