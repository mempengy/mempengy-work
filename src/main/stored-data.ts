import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppPaths } from './paths';

const MARKER = 'clear-data.pending';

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

/** Everything derived from chats is in `history`, and the files they made are in `workspaces`. Settings, keys, memory, skills and plugins are elsewhere. */
export function dataSizes(paths: AppPaths): { history: number; workspaces: number } {
  return { history: sizeOf(paths.history), workspaces: sizeOf(paths.workspaces) };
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
