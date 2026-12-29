import { ArtifactStore } from '@mempengy/core/artifacts';
import { createDatabaseData } from '@mempengy/core/data/database';
import { DatabaseArtifacts } from '@mempengy/core/data/database/artifacts';
import { findOrphanedRuns } from '@mempengy/core/data/database/control-plane';
import type { AppDb } from '@mempengy/core/domains';
import { storageRegistry, type BlobStore } from '@mempengy/core/storage';
import { ThreadStore } from '@mempengy/core/threads';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import { openTestDb } from './db-fixture';

/** The stores for chats and for what was said in them on a database, as startup makes them. */
export function storesOn(appDb: AppDb) {
  const appData = createDatabaseData(appDb);
  const threads = new ThreadStore(appData.threads, appData.threads);

  const transcripts = new TranscriptStore(appData.transcripts, threads);

  return { appData, threads, transcripts, findOrphans: () => findOrphanedRuns(appDb) };
}

/** The app's database with those stores. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const { db, appDb } = openTestDb(path);

  return { db, appDb, ...storesOn(appDb) };
}

/** The artifact store on a test database, with its files in memory unless the test keeps them somewhere. */
export const artifactsOn = (appDb: AppDb, now?: () => number, blobs: BlobStore = storageRegistry.createLazyBlobStore('memory:')): ArtifactStore =>
  new ArtifactStore(new DatabaseArtifacts(appDb, blobs), now);
