import { HuddleRecords } from '@mempengy/features/huddle/server/records';
import type { HuddleDatabase } from '@mempengy/features/huddle/server/db-types';
import { schema as huddleSchema } from '@mempengy/features/huddle/server/schema';
import { HuddleStore } from '@mempengy/features/huddle/server/store';
import { openFeatureFixture, type TestDb, wrapFeatureDatabase } from './db-fixture';

export function huddleFixture(): TestDb {
  return openFeatureFixture<HuddleDatabase>(huddleSchema).raw;
}

const opened = new WeakMap<TestDb, HuddleRecords>();

/** The huddle's own database for a test's app database: one per app database, in memory. */
export function huddleDbOf(appDb: TestDb): HuddleRecords {
  let database = opened.get(appDb);
  if (!database) {
    opened.set(
      appDb,
      (database = new HuddleRecords(wrapFeatureDatabase<HuddleDatabase>(huddleFixture()), {
        hats: [],
        teams: [],
        chatHats: [],
        huddles: [],
        members: [],
        messages: [],
        questions: [],
        inbox: [],
        focus: []
      }))
    );
  }

  return database;
}

/** A huddle store on that database, which marks a member's chat in the app's database as the app does. */
export function newHuddleStore(appDb: TestDb): HuddleStore {
  return new HuddleStore(huddleDbOf(appDb), (threadId) => {
    appDb.prepare("UPDATE threads SET kind = 'agent' WHERE id = ?").run(threadId);
  });
}
