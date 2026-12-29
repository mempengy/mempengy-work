// Where each user's settings, connectors, skills and plugins are kept, for every app that has users (docs/user-files.md).
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Cluster } from '../cluster';
import { ownerDirectory } from '../owned-stores';
import type { AppPaths } from '../paths';
import type { Shutdown } from '../shutdown';
import { createDiskFiles, openDatabaseFiles, type UserFiles } from '../user-files';
import { importEarlierFiles } from '../user-files/import-earlier';
import type { ProcessModels } from './models';
import type { ProcessStores } from './stores';

const TOPIC = 'user files';

/** Opens a user's files. The app opens them once for each container. */
export type OpenUserFiles = (ownerId: string) => Promise<UserFiles>;

/** For an app with a machine of its own: the files are where they always were. */
export function userFilesOnDisk(paths: AppPaths): OpenUserFiles {
  return (ownerId) => Promise.resolve(createDiskFiles({ textsDir: ownerDirectory(paths.config, ownerId), foldersDir: ownerDirectory(paths.user, ownerId) }));
}

/** For a server: in its database and blob store. What it kept in files before is taken over the first time each user is opened. */
export function userFilesInDatabase(
  paths: AppPaths,
  { appDb, cipher, cluster, leases }: Pick<ProcessModels, 'appDb' | 'cipher' | 'cluster' | 'leases'>,
  { rootBlobs }: Pick<ProcessStores, 'rootBlobs'>
): OpenUserFiles {
  // Servers that were given one cache folder must not take each other's copies away.
  const copies = join(paths.userFileCopies, createHash('sha256').update(leases.holderId).digest('hex').slice(0, 16));

  return async (ownerId) => {
    const files = await openDatabaseFiles({
      db: appDb,
      ownerId,
      cipher,
      blobs: rootBlobs.scope('user-files'),
      copiesDir: join(copies, createHash('sha256').update(ownerId).digest('hex').slice(0, 32)),
      announce: () => cluster?.publishNotice(TOPIC, { ownerId })
    });
    await importEarlierFiles(files, paths, ownerId);

    return files;
  };
}

/** Another server changed a user's files: the user's are read again if they are open here. Those that are not are read when they open. */
export function followUserFiles(cluster: Cluster, refresh: (ownerId: string) => Promise<void> | undefined, shutdown: Shutdown): void {
  shutdown.add(
    'user files',
    cluster.onNotice(TOPIC, (body) => {
      const { ownerId } = body as { ownerId: string };
      void refresh(ownerId)?.catch((error: unknown) => console.warn('[user files] Could not read what another server changed:', error));
    })
  );
}
