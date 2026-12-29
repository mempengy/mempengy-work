// What a server with containers keeps: the database, the files and the line to the other servers on them.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createProcessStores } from '../../boot/stores';
import { Cluster } from '../../cluster';
import { createFeatureDatabases, registerFeatureStatics } from '../../contrib-host/host';
import type { MainFeature } from '../../contrib-host/types';
import { openAppDatabase } from '../../domains';
import { appPaths } from '../../paths';
import { nodeIdIn } from '../../run-leases';
import { storageRegistry } from '../../storage';
import type { StorageLimits } from '../../blob-quota';

/** A window's call passed to another server may wait for a container to start. */
const CLUSTER_CALL_TIMEOUT_MS = 10 * 60_000;

export interface ServerStorageOptions {
  dataDir: string;
  databaseUrl: string;
  features: MainFeature[];
  /** Where files are kept, when not in the data folder. */
  blobUrl: string | undefined;
  limits: StorageLimits;
  /** This server's name among those on the database. Without one the data folder keeps one. */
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
  const stores = createProcessStores(paths, { appDb }, { blobs, limits: () => limits });
  const nodeId = named || nodeIdIn(join(paths.config, 'node-id'));
  const notifications = backend.notifications!;
  const cluster = new Cluster(appDb, notifications, {
    nodeId,
    callTimeoutMs: CLUSTER_CALL_TIMEOUT_MS,
    onFailure: (failure) => console.warn(`[cluster] ${failure.message}`)
  });
  registerFeatureStatics(features);
  const featureDatabases = createFeatureDatabases(backend.openFeature);

  return {
    appDb,
    stores,
    cluster,
    nodeId,
    features,
    featureDatabases,
    async close() {
      await cluster.close();
      await notifications.close();
      await featureDatabases.close();
      await appDb.destroy();
    }
  };
}

export type ServerStorage = Awaited<ReturnType<typeof openServerStorage>>;
