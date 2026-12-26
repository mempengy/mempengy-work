import { ThreadStore } from '../../src/main/db';
import { openLocalDatabase } from '../../src/main/migrations';
import { TranscriptStore } from '../../src/main/transcript-store';

/** The app's database with the stores for chats and for what was said in them, as startup makes them. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const { db, appDb } = openLocalDatabase(path);
  const threads = new ThreadStore(appDb);

  return { db, appDb, threads, transcripts: new TranscriptStore(appDb, threads) };
}
