import type { Generated } from 'kysely';
import type { PermissionMode, ThreadMode } from '@mempengy/shared/events';
import type { ThreadKind } from '@mempengy/shared/thread-kinds';

export type { ThreadKind };
export type TitleSource = 'default' | 'provisional' | 'generated' | 'user';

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

export interface ThreadsTables {
  threads: ThreadsTable;
  items: ItemsTable;
  thread_meta: ThreadMetaTable;
  chat_modes: ChatModesTable;
  side_chats: SideChatsTable;
}
