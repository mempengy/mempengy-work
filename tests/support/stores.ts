import { ThreadStore } from '../../src/main/db';
import { openAppDb } from '../../src/main/migrations';
import { TranscriptStore } from '../../src/main/transcript-store';

/** The app's database with the stores for chats and for what was said in them, as startup makes them. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const db = openAppDb(path);
  const threads = new ThreadStore(db);

  return { db, threads, transcripts: new TranscriptStore(db, threads) };
}
