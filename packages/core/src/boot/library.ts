import { connectCoreData } from '../data/connect-core';
import { createDatabaseData } from '../data/database';
import { join } from 'node:path';
import { ThreadStore } from '../threads';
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
  if (appDb.rowSecurity?.bypasses) {
    console.warn(
      `[database] The role "${appDb.rowSecurity.role}" skips row-level security, so users are kept apart only by the app's own query rule. Connect as a role that is not a superuser and does not have BYPASSRLS.`
    );
  }

  shutdown.add('database', () => appDb.destroy());
  const appData = connectCoreData(createDatabaseData(appDb));
  const threads = new ThreadStore(appData.threads, appData.threads);
  const projects = new ProjectStore(appData.projects, paths.workspaces, [paths.root, paths.cache]);
  const onboarded = readStored(join(paths.config, 'settings.json')).onboarded;

  return {
    appDb,
    notifications: selected.notifications,
    openFeature: selected.openFeature,
    estimateDatabaseBytes: selected.estimateDatabaseBytes,
    appData,
    threads,
    projects,
    onboarded
  };
}

export type Library = Awaited<ReturnType<typeof openLibrary>>;
