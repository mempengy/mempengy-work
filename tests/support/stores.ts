import { DatabaseTranscripts } from '@mempengy/core/data/database/transcripts';
import { ThreadStore } from '@mempengy/core/db';
import { TranscriptStore } from '@mempengy/core/transcript-store';
import { openTestDb } from './db-fixture';

/** The app's database with the stores for chats and for what was said in them, as startup makes them. In memory unless given a path. */
export function openStores(path = ':memory:') {
  const { db, appDb } = openTestDb(path);
  const threads = new ThreadStore(appDb);

  return { db, appDb, threads, transcripts: new TranscriptStore(new DatabaseTranscripts(appDb), threads) };
}
