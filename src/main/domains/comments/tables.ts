import type { Generated } from 'kysely';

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

export interface CommentsTables {
  comments: CommentsTable;
}
