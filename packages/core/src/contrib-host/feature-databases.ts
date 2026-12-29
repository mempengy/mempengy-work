/**
 * The features' databases of one process. Each is opened, migrated and given its owner columns once, however many users ask, and each
 * user is handed a view of that one connection which only ever reads and writes their own rows.
 */
import type { Kysely, KyselyPlugin } from 'kysely';
import { currentAudience, OwnerScopePlugin, runAsOwner, runUnscoped, type OwnershipMap } from '../ownership';
import { createFeatureDb, type FeatureDb, type FeatureMigrations, type OpenFeatureDatabase } from './feature-database';
import { prepareOwnedDatabase, type OwnedDatabase } from './feature-ownership';

export interface FeatureDatabases {
  /** The feature's database as one user sees it. Closing the view leaves the shared connection open. */
  viewFor<Schema>(ownerId: string, featureId: string, migrations: FeatureMigrations): Promise<FeatureDb<Schema>>;
  /** Closes every connection. No view can be made or used afterwards. */
  close(): Promise<void>;
}

/** As `FeatureDatabases`, for the holder that alone uses them and so may close one feature's. */
export interface ClosableFeatureDatabases extends FeatureDatabases {
  closeFeature(featureId: string): Promise<void>;
}

// MERGE: this is `new OwnerScopePlugin(map, { boundTo: ownerId })`, which ownership.ts is gaining. Delete this function and use that.
/** Narrows every query to the owner's rows, and refuses one made while acting for someone else. */
function createBoundOwnerPlugin(map: OwnershipMap, ownerId: string): KyselyPlugin {
  const scoped = new OwnerScopePlugin(map);

  return {
    transformQuery: (args) => {
      const acting = currentAudience();
      if (acting && acting.ownerId !== ownerId) {
        throw new Error('A database bound to one user was queried while acting for another.');
      }

      return runAsOwner(ownerId, () => scoped.transformQuery(args));
    },
    transformResult: (args) => scoped.transformResult(args)
  };
}

function createOwnerView<Schema>({ database, map }: OwnedDatabase<unknown>, ownerId: string): FeatureDb<Schema> {
  const view = createFeatureDb((database.kysely as unknown as Kysely<Schema>).withPlugin(createBoundOwnerPlugin(map, ownerId)));
  /** Row security in the database asks who is acting when a connection is taken, so work with nobody acting is named as the owner's. */
  const asActing = <Result>(work: () => Result): Result => (currentAudience() ? work() : runAsOwner(ownerId, work));

  return {
    kysely: view.kysely,
    all: (query) => asActing(() => view.all(query)),
    first: (query) => asActing(() => view.first(query)),
    run: (query) => asActing(() => view.run(query)),
    transaction: (work) => asActing(() => view.transaction(work)),
    close: async () => undefined
  };
}

export function createClosableFeatureDatabases(open: OpenFeatureDatabase): ClosableFeatureDatabases {
  const openings = new Map<string, Promise<OwnedDatabase<unknown>>>();
  let isClosed = false;

  const openingOf = (featureId: string, migrations: FeatureMigrations): Promise<OwnedDatabase<unknown>> => {
    let opening = openings.get(featureId);
    if (!opening) {
      // Migrating and adding the owner columns is for every user's rows, not for those of whoever happened to ask first.
      opening = runUnscoped(() => prepareOwnedDatabase<unknown>(open, featureId, migrations));
      openings.set(featureId, opening);
      // A failed opening is not kept, so the next one asking tries again.
      opening.catch(() => openings.delete(featureId));
    }

    return opening;
  };

  const closeOpening = async (opening: Promise<OwnedDatabase<unknown>>): Promise<void> => {
    // One that failed to open has closed itself.
    const opened = await opening.catch(() => undefined);
    await opened?.database.close();
  };

  return {
    async viewFor<Schema>(ownerId: string, featureId: string, migrations: FeatureMigrations) {
      if (!ownerId) {
        throw new Error('An owner is required');
      }

      if (isClosed) {
        throw new Error('The feature databases are closed.');
      }

      const opened = await openingOf(featureId, migrations);

      return createOwnerView<Schema>(opened, ownerId);
    },
    async closeFeature(featureId) {
      const opening = openings.get(featureId);
      openings.delete(featureId);
      if (opening) {
        await closeOpening(opening);
      }
    },
    async close() {
      isClosed = true;
      const closing = [...openings.values()].map(closeOpening);
      openings.clear();
      const results = await Promise.allSettled(closing);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) {
        throw failed.reason;
      }
    }
  };
}

/** Process scope: opens each feature's database once and migrates it once. */
export function createFeatureDatabases(open: OpenFeatureDatabase): FeatureDatabases {
  const { viewFor, close } = createClosableFeatureDatabases(open);

  return { viewFor, close };
}
