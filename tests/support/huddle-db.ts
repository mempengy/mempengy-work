import { HuddleRecords } from '../../contrib/huddle/server/records';
import { DatabaseSync } from 'node:sqlite';
import { wrapFeatureDatabase } from '../../src/main/persistence/sqlite-features';
import type { HuddleDatabase } from '../../contrib/huddle/server/db-types';
import { migrationModules } from '../../contrib/huddle/server/migrations';
import { HuddleStore } from '../../contrib/huddle/server/store';

import { compileMigrationSteps } from '../../src/main/persistence/sqlite-dialect';

export function huddleFixture() {
  const raw = new DatabaseSync(':memory:');
  for (const step of compileMigrationSteps(migrationModules)) {
    raw.exec(step);
  }
  return raw;
}

const opened = new WeakMap<DatabaseSync, HuddleRecords>();

/** The huddle's own database for a test's app database: one per app database, in memory. */
export function huddleDbOf(appDb: DatabaseSync): HuddleRecords {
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
export function newHuddleStore(appDb: DatabaseSync): HuddleStore {
  return new HuddleStore(huddleDbOf(appDb), (threadId) => {
    appDb.prepare("UPDATE threads SET kind = 'agent' WHERE id = ?").run(threadId);
  });
}
