import type { Generated } from 'kysely';
import type { ThreadMode } from '@mempengy/shared/events';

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
  remote_url: Generated<string | null>;
  extra_folders: Generated<string>;
  mode: Generated<ThreadMode>;
  allowed_commands: Generated<string>;
  created_at: number;
}

export interface WorkspacesTables {
  workspaces: WorkspacesTable;
  projects: ProjectsTable;
}
