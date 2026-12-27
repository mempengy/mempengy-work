import { join } from 'node:path';
import { ThreadStore } from '../db';
import { openAppDatabase } from '../domains';
import { storageRegistry, type LibraryBackend } from '../storage';
import type { AppPaths } from '../paths';
import { ProjectStore } from '../projects';
import { readStored } from '../settings/stored';
import type { Shutdown } from '../shutdown';
import { applyPendingClearAsync } from '../stored-data';

export type { LibraryBackend };

/** Only the local data needed to restore a draft. The agent adopts the same stores and connection. */
export async function openLibrary(paths: AppPaths, shutdown: Shutdown, backend?: LibraryBackend, databaseUrl?: string, blobUrl?: string) {
  const featureDir = join(paths.history, 'feature-databases');
  await applyPendingClearAsync(paths, {
    clearDatabase: () => storageRegistry.clearDatabase(databaseUrl, { defaultPath: paths.db, featureDir }),
    clearBlobs: () => storageRegistry.clearBlobStore(blobUrl, { defaultDir: paths.history })
  });
  const selected =
    backend ??
    (await storageRegistry.openDatabase(databaseUrl, {
      defaultPath: paths.db,
      featureDir
    }));
  const appDb = await openAppDatabase(selected);
  shutdown.add('database', () => appDb.destroy());
  const threads = new ThreadStore(appDb);
  const projects = new ProjectStore(appDb, paths.workspaces, [paths.root, paths.cache]);
  const onboarded = readStored(join(paths.config, 'settings.json')).onboarded;

  return { appDb, openFeature: selected.openFeature, estimateDatabaseBytes: selected.estimateDatabaseBytes, threads, projects, onboarded };
}

export type Library = Awaited<ReturnType<typeof openLibrary>>;
