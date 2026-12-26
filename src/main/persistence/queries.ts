import type { RawBuilder, Transaction } from 'kysely';
import type { ThreadMode } from '../../shared/events';
import type { ScopedContentHit } from '../transcript-store';
import type { AppDatabase } from './schema';
import type { AppDb } from './database';

export interface ArtifactSearchRow {
  threadId: string;
  id: number;
  kind: string;
  format: string | null;
  title: string;
  snippet: string;
}

/** Operations whose SQL or result handling depends on the database engine. */
export interface DatabaseQueries {
  afterImport?: (tx: Transaction<AppDatabase>) => Promise<void>;
  threadOrder: RawBuilder<unknown>;
  titleMatch(query: string): RawBuilder<boolean> | null;
  searchArtifacts(db: AppDb, query: string, mode: ThreadMode, visibility: RawBuilder<boolean>, limit: number): Promise<ArtifactSearchRow[]>;
  searchContent(db: AppDb, query: string, filters: RawBuilder<unknown>[], limit: number): Promise<ScopedContentHit[]>;
  orphanedRuns(db: AppDb): Promise<string[]>;
  containsText(value: string): RawBuilder<boolean>;
  insertItem(db: AppDb, item: { thread_id: string; kind: string; json: string; at: number }): Promise<number>;
}
