// What a server with containers keeps: the database, the files and the line to the other servers on them.
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createBlobStores } from '../../boot/stores';
import { createFeatureDatabases, registerFeatureStatics } from '../../contrib-host/host';
import type { MainFeature } from '../../contrib-host/types';
import { openAppDatabase } from '../../domains';
import { appPaths } from '../../paths';
import { storageRegistry } from '../../storage';
import type { StorageLimits } from '../../blob-quota';
import { createLocalControlBus, createPostgresControlBus } from './control-bus';

export interface ServerStorageOptions {
  dataDir: string;
  /** Database connection URL. Omitted (or SQLite/file URL) uses local SQLite in `dataDir` for single-replica servers. */
  databaseUrl: string | undefined;
  features: MainFeature[];
  /** Where files are kept, when not in the data folder. */
  blobUrl: string | undefined;
  limits: StorageLimits;
  /** This server's name among those on the database. Without one each process gets a unique name. */
  nodeId: string | undefined;
}

export async function openServerStorage({ dataDir, databaseUrl, features, blobUrl, limits, nodeId: named }: ServerStorageOptions) {
  const paths = appPaths(dataDir, join(dataDir, 'cache'));
  for (const dir of [paths.history, paths.config, paths.user, paths.cache]) {
    mkdirSync(dir, { recursive: true });
  }

  const backend = await storageRegistry.openDatabase(databaseUrl, { defaultPath: paths.db, featureDir: join(paths.history, 'feature-databases') });
  const appDb = await openAppDatabase(backend);
  if (appDb.rowSecurity?.bypasses) {
    console.warn(
      `[database] The role "${appDb.rowSecurity.role}" skips row-level security, so users are kept apart only by the app's own query rule. Connect as a role that is not a superuser and does not have BYPASSRLS.`
    );
  }

  const blobs = await storageRegistry.openBlobStore(blobUrl, { defaultDir: paths.history });
  const stores = createBlobStores(paths, { appDb }, { blobs, limits: () => limits });
  const nodeId = named || randomUUID();
  const bus = backend.notifications
    ? createPostgresControlBus(appDb, backend.notifications, {
        nodeId,
        onFailure: (failure) => console.warn(`[cluster] ${failure.message}`)
      })
    : createLocalControlBus(nodeId);
  registerFeatureStatics(features);
  const featureDatabases = createFeatureDatabases(backend.openFeature);

  return {
    appDb,
    bus,
    cluster: bus.cluster,
    stores,
    nodeId,
    features,
    featureDatabases,
    async close() {
      await bus.close();
      await featureDatabases.close();
      await appDb.destroy();
    }
  };
}

export type ServerStorage = Awaited<ReturnType<typeof openServerStorage>>;
