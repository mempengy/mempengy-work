export interface UserTextsTable {
  owner_id: string;
  name: string;
  content: string;
  revision: number;
  updated_at: number;
}

export interface UserFoldersTable {
  owner_id: string;
  name: string;
  fingerprint: string;
  blob_key: string;
  size: number;
  updated_at: number;
}

export interface UserFilesTables {
  user_texts: UserTextsTable;
  user_folders: UserFoldersTable;
}
