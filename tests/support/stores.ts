import { ThreadStore } from '../../src/main/db';
import { TranscriptStore } from '../../src/main/transcript-store';
import { openTestDb } from './db-fixture';

/** The app's database with the stores for chats and for what was said in them, as startup makes them. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const { db, appDb } = openTestDb(path);
  const threads = new ThreadStore(appDb);

  return { db, appDb, threads, transcripts: new TranscriptStore(appDb, threads) };
}
