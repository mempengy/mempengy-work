import { join } from 'node:path';
import { ThreadStore } from '../db';
import { openAppDb } from '../migrations';
import type { AppPaths } from '../paths';
import { wrapSqliteDatabase } from '../persistence';
import { ProjectStore } from '../projects';
import { readStored } from '../settings/stored';
import type { Shutdown } from '../shutdown';
import { applyPendingClear } from '../stored-data';

/** Only the local data needed to restore a draft. The agent adopts the same stores and connection. */
export function openLibrary(paths: AppPaths, shutdown: Shutdown) {
  applyPendingClear(paths);
  const db = openAppDb(paths.db);
  const appDb = wrapSqliteDatabase(db);
  shutdown.add('database', () => db.close());
  const threads = new ThreadStore(appDb);
  const projects = new ProjectStore(appDb, paths.workspaces, [paths.root, paths.cache]);
  const onboarded = readStored(join(paths.config, 'settings.json')).onboarded;

  return { db, appDb, threads, projects, onboarded };
}

export type Library = ReturnType<typeof openLibrary>;
