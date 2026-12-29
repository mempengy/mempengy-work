import { HuddleRecords } from '@mempengy/features/huddle/server/records';
import { createHuddleData, type HuddleDatabase } from '@mempengy/features/huddle/data/database';
import { schema as huddleSchema } from '@mempengy/features/huddle/data/schema';
import { HuddleStore } from '@mempengy/features/huddle/server/store';
import { dataSideOf, openFeatureFixture, type TestDb, wrapFeatureDatabase } from './db-fixture';

export function huddleFixture(): TestDb {
  return openFeatureFixture<HuddleDatabase>(huddleSchema).raw;
}

const databases = new WeakMap<TestDb, ReturnType<typeof wrapFeatureDatabase<HuddleDatabase>>>();
const opened = new WeakMap<TestDb, HuddleRecords>();

/** The huddle's own database for a test's app database: one per app database, in memory. */
export function huddleDatabaseOf(appDb: TestDb) {
  let database = databases.get(appDb);
  if (!database) {
    databases.set(appDb, (database = wrapFeatureDatabase<HuddleDatabase>(huddleFixture())));
  }

  return database;
}

/** The huddle's records on that database. */
export function huddleDbOf(appDb: TestDb): HuddleRecords {
  let records = opened.get(appDb);
  if (!records) {
    const kept = createHuddleData(dataSideOf(huddleDatabaseOf(appDb)));
    opened.set(
      appDb,
      (records = new HuddleRecords(kept, {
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

  return records;
}

/** A huddle store on that database, which marks a member's chat in the app's database as the app does. */
export function newHuddleStore(appDb: TestDb): HuddleStore {
  return new HuddleStore(huddleDbOf(appDb), (threadId) => {
    appDb.prepare("UPDATE threads SET kind = 'agent' WHERE id = ?").run(threadId);
  });
}
