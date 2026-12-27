import type { Generated } from 'kysely';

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

export interface ArtifactsTables {
  artifacts: ArtifactsTable;
  artifact_versions: ArtifactVersionsTable;
  doc_blocks: DocBlocksTable;
  doc_block_versions: DocBlockVersionsTable;
  artifact_claim_waits: ArtifactClaimWaitsTable;
  artifact_claims: ArtifactClaimsTable;
}
