// A data half that hands its database to the test, for tests of the database a host opens for a feature. A real data half never does:
// its working half gets only operations on plain values.
import type { FeatureData } from '@mempengy/core/data/database/feature-data';
import { currentOwnerId } from '@mempengy/core/ownership';
import type { FeatureDb, NamedMigrations } from '@mempengy/core/storage';

export function rawDataHalf<Schema>(migrations: NamedMigrations) {
  const opened = new Map<string, FeatureDb<Schema>>();
  const dataHalf: FeatureData<Schema, object> = {
    migrations,
    operations: {},
    implement: ({ db, ownerId }) => {
      opened.set(ownerId, db);

      return {};
    }
  };

  /** The database the current user's host opened: call it while setting the feature up. */
  return { dataHalf, openDatabase: () => Promise.resolve(opened.get(currentOwnerId())!) };
}
