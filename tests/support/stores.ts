import { ThreadStore } from '../../src/main/db';
import { openAppDb } from '../../src/main/migrations';
import { wrapSqliteDatabase } from '../../src/main/persistence';
import { TranscriptStore } from '../../src/main/transcript-store';

/** The app's database with the stores for chats and for what was said in them, as startup makes them. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const db = openAppDb(path);
  const appDb = wrapSqliteDatabase(db);
  const threads = new ThreadStore(appDb);

  return { db, appDb, threads, transcripts: new TranscriptStore(appDb, threads) };
}
