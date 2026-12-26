import type { DatabaseSync } from 'node:sqlite';
import { openFeatureDatabase, wrapFeatureDatabase, type FeatureDb } from '../../src/main/contrib-host/feature-database';
import type { HuddleDatabase } from '../../contrib/huddle/server/db-types';
import { HUDDLE_STEPS } from '../../contrib/huddle/server/steps';
import { HuddleStore } from '../../contrib/huddle/server/store';

const opened = new WeakMap<DatabaseSync, FeatureDb<HuddleDatabase>>();

/** The huddle's own database for a test's app database: one per app database, in memory. */
export function huddleDbOf(appDb: DatabaseSync): FeatureDb<HuddleDatabase> {
  let database = opened.get(appDb);
  if (!database) {
    opened.set(appDb, (database = wrapFeatureDatabase<HuddleDatabase>(openFeatureDatabase(':memory:', HUDDLE_STEPS))));
  }

  return database;
}

/** A huddle store on that database, which marks a member's chat in the app's database as the app does. */
export function newHuddleStore(appDb: DatabaseSync): HuddleStore {
  return new HuddleStore(huddleDbOf(appDb), (threadId) => {
    appDb.prepare("UPDATE threads SET kind = 'agent' WHERE id = ?").run(threadId);
  });
}
