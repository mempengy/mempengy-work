import { ArtifactStore } from '@mempengy/core/artifacts';
import type { SideChatSource } from '@mempengy/shared/ipc';
import { DatabaseSaver } from '@mempengy/core/agent/checkpoints/checkpointer';
import { DatabaseCheckpoints } from '@mempengy/core/data/database/checkpoints';
import { connectCoreData } from '@mempengy/core/data/connect-core';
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
  const appData = connectCoreData(createDatabaseData(appDb));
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
  new ArtifactStore(connectCoreData({ artifacts: new DatabaseArtifacts(appDb, blobs) }).artifacts, now);

/** The checkpointer on a test database. */
export const saverOn = (appDb: AppDb): DatabaseSaver => new DatabaseSaver(connectCoreData({ checkpoints: new DatabaseCheckpoints(appDb) }).checkpoints);

/** Chat rows under given ids: the saved state of a chat is kept only for a chat that is there. */
export async function addChats(appDb: AppDb, ...ids: string[]): Promise<void> {
  for (const id of ids) {
    await appDb.insertInto('threads').values({ id, title: 'T', model: 'm', created_at: 1, updated_at: 1 }).execute();
  }
}

/** A new side chat of `parentId`, as the app starts one. */
export async function addSideChat(threads: ThreadStore, parentId: string, source: Partial<SideChatSource> = {}, title = 'Side'): Promise<string> {
  const { chat } = await threads.fork(parentId, {
    title,
    upToCheckpointId: null,
    sideSource: { type: 'general', label: 'l', quote: '', ...source }
  });

  return chat.id;
}

/** Cuts a chat's saved state back to a checkpoint and leaves its transcript: a rewind from past its last item. */
export async function rewindState(appDb: AppDb, chatId: string, upToCheckpointId: string | null): Promise<void> {
  await createDatabaseData(appDb).threads.rewind(chatId, { itemId: Number.MAX_SAFE_INTEGER, upToCheckpointId });
}

/** A new chat with another's saved state, all of it or up to a checkpoint. Returns its ID. */
export async function forkState(appDb: AppDb, chatId: string, upToCheckpointId?: string): Promise<string> {
  const { threads } = createDatabaseData(appDb);
  const { chat } = await threads.fork(chatId, { title: 'Fork', titleSource: 'user', parentId: chatId, upToCheckpointId });

  return chat.id;
}
