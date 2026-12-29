export interface UserDocumentsTable {
  owner_id: string;
  name: string;
  content: string;
  updated_at: number;
}

export interface UserArchivesTable {
  owner_id: string;
  kind: 'skill' | 'githubSkill' | 'plugin' | 'marketplace';
  name: string;
  hash: string;
  blob_key: string;
  size: number;
  is_enabled: number;
  updated_at: number;
}

export interface SavedWorkPartsTable {
  owner_id: string;
  project_id: string;
  part: string;
  blob_key: string;
  size: number;
  created_at: number;
}

export interface SavedWorkTable {
  owner_id: string;
  project_id: string;
  folder: string;
  remote_url: string;
  branch: string;
  head: string;
  bundle_part: string;
  files_part: string;
  saved_at: number;
}

export interface UserFilesTables {
  user_documents: UserDocumentsTable;
  user_archives: UserArchivesTable;
  saved_work_parts: SavedWorkPartsTable;
  saved_work: SavedWorkTable;
}
