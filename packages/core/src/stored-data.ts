import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppPaths } from './paths';
import type { BlobStore } from './storage';

const MARKER = 'clear-data.pending';
const RESET_MARKER = 'reset-app.pending';
/** The single-instance lock's files, in `userData`. Deleting them would let a second copy start. */
const LOCK_PREFIX = 'Singleton';

function sizeOf(path: string): number {
  try {
    const st = statSync(path);
    if (!st.isDirectory()) {
      return st.size;
    }

    return readdirSync(path).reduce((total, name) => total + sizeOf(join(path, name)), 0);
  } catch {
    return 0;
  }
}

/** Everything derived from chats is in `history`, and the files they made are in `workspaces`. Settings, keys, skills, plugins and features' settings are elsewhere. */
export function dataSizes(paths: AppPaths): { history: number; workspaces: number } {
  return { history: sizeOf(paths.history), workspaces: sizeOf(paths.workspaces) };
}

export interface StorageSizeHooks {
  estimateDatabaseBytes?: () => number | Promise<number>;
  blobs?: BlobStore;
}

/** Provider-aware storage usage: uses RDBMS + BlobStore size hooks when available, falling back to local disk sizing. */
export async function storageSizes(paths: AppPaths, hooks: StorageSizeHooks = {}): Promise<{ history: number; workspaces: number }> {
  const localHistory = sizeOf(paths.history);
  const workspaces = sizeOf(paths.workspaces);
  const dbBytes = hooks.estimateDatabaseBytes ? await hooks.estimateDatabaseBytes() : 0;
  const blobBytes = hooks.blobs ? await hooks.blobs.size() : 0;
  const providerBytes = dbBytes + blobBytes;

  return {
    history: Math.max(localHistory, providerBytes),
    workspaces
  };
}

/** The database is open now, so the wipe waits for the next launch: this leaves a note, and `applyPendingClear` does the deleting before anything opens a file. */
export function scheduleClear(paths: AppPaths) {
  writeFileSync(join(paths.private, MARKER), String(Date.now()));
}

/** Call first thing at startup. Empties the workspaces folder but keeps the folder itself; folders the user linked live elsewhere and are never touched. */
export function applyPendingClear(paths: AppPaths): boolean {
  const marker = join(paths.private, MARKER);
  if (!existsSync(marker)) {
    return false;
  }

  rmSync(paths.history, { recursive: true, force: true });
  mkdirSync(paths.history, { recursive: true });
  if (existsSync(paths.workspaces)) {
    for (const name of readdirSync(paths.workspaces)) {
      rmSync(join(paths.workspaces, name), { recursive: true, force: true });
    }
  }

  rmSync(marker, { force: true });

  return true;
}

export interface ClearStorageHooks {
  clearDatabase?: () => Promise<void>;
  clearBlobs?: () => Promise<void>;
}

/** Provider-aware startup clear: delegates wiping to RDBMS and Blob providers before clearing local history and workspaces. */
export async function applyPendingClearAsync(paths: AppPaths, hooks: ClearStorageHooks = {}): Promise<boolean> {
  const marker = join(paths.private, MARKER);
  if (!existsSync(marker)) {
    return false;
  }

  await hooks.clearDatabase?.();
  await hooks.clearBlobs?.();
  applyPendingClear(paths);

  return true;
}

/** Like `scheduleClear`, for everything the app keeps. The note sits at the root, outside every folder the reset deletes. */
export function scheduleReset(paths: AppPaths) {
  writeFileSync(join(paths.root, RESET_MARKER), String(Date.now()));
}

/**
 * Call after the single-instance lock is taken and before the window opens, which is when Chromium starts using `browser`.
 * What cannot be deleted is logged and left: trying again at a later start would delete what the user has set up since.
 */
export function applyPendingReset(paths: AppPaths): boolean {
  const marker = join(paths.root, RESET_MARKER);
  if (!existsSync(marker)) {
    return false;
  }

  const remove = (path: string) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (e) {
      console.error(`[reset] Could not delete ${path}:`, e);
    }
  };

  const listNames = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
  for (const name of listNames(paths.private)) {
    if (join(paths.private, name) !== paths.browser) {
      remove(join(paths.private, name));
    }
  }

  for (const name of listNames(paths.browser)) {
    if (!name.startsWith(LOCK_PREFIX)) {
      remove(join(paths.browser, name));
    }
  }

  remove(paths.shared);
  remove(paths.cache);
  rmSync(marker, { force: true });

  return true;
}
