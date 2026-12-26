import { join } from 'node:path';
import { ThreadStore } from '../db';
import { openAppDatabase, type DatabaseBackend } from '../persistence';
import type { OpenFeatureDatabase } from '../contrib-host/feature-database';
import { localFeatureDatabases } from '../persistence/sqlite-features';
import { createSqliteBackend } from '../persistence/sqlite-dialect';
import type { AppPaths } from '../paths';
import { ProjectStore } from '../projects';
import { readStored } from '../settings/stored';
import type { Shutdown } from '../shutdown';
import { applyPendingClear } from '../stored-data';

export type LibraryBackend = DatabaseBackend & { openFeature: OpenFeatureDatabase };

/** Only the local data needed to restore a draft. The agent adopts the same stores and connection. */
export async function openLibrary(paths: AppPaths, shutdown: Shutdown, backend?: LibraryBackend) {
  applyPendingClear(paths);
  const selected = backend ?? {
    ...createSqliteBackend(paths.db),
    openFeature: localFeatureDatabases(join(paths.history, 'feature-databases'))
  };
  const appDb = await openAppDatabase(selected);
  shutdown.add('database', () => appDb.destroy());
  const threads = new ThreadStore(appDb);
  const projects = new ProjectStore(appDb, paths.workspaces, [paths.root, paths.cache]);
  const onboarded = readStored(join(paths.config, 'settings.json')).onboarded;

  return { appDb, openFeature: selected.openFeature, estimateDatabaseBytes: selected.estimateDatabaseBytes, threads, projects, onboarded };
}

export type Library = Awaited<ReturnType<typeof openLibrary>>;
