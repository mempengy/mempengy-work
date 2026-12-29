// Which folders of this server's own disk a user may work in. The local user, who is the operator, may use any.
import { realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { AppDb } from './domains';
import { runUnscoped } from './ownership';

/** Whether the user may use a folder of this machine. */
export type FolderRule = (folder: string) => boolean;

/** The path with its links followed. Of one that is not there (yet), the part that is there. */
export function realOf(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);

    return parent === absolute ? absolute : join(realOf(parent), basename(absolute));
  }
}

export const isWithin = (path: string, base: string): boolean => path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);

/** Real paths are compared, so a link inside a user's folder does not lead out of it. */
export function onlyFoldersIn(allowed: readonly string[]): FolderRule {
  return (folder) => {
    const path = realOf(folder);

    return allowed.some((base) => isWithin(path, realOf(base)));
  };
}

/**
 * The folders made for this user's projects before each user had an area of their own: they lie side by side in `workspacesDir`, with
 * nothing in their names to say whose they are. A folder is the user's when the first project that was ever made on it is. Anyone else
 * who has since made a project on it, or on a folder inside it, does not get it.
 */
export async function findEarlierFolders(db: AppDb, workspacesDir: string): Promise<string[]> {
  const mine = await db.selectFrom('projects').select(['id', 'folder_path']).where('folder_path', 'is not', null).execute();
  const areSideBySide = (folder: string) => folder.startsWith(workspacesDir + sep) && !relative(workspacesDir, folder).includes(sep);
  const found: string[] = [];
  for (const { id, folder_path: folder } of mine) {
    if (!folder || !areSideBySide(folder)) {
      continue;
    }

    const first = await runUnscoped(() =>
      db
        .selectFrom('projects')
        .select('id')
        .where((where) => where.or([where('folder_path', '=', folder), where('folder_path', 'like', `${folder}${sep}%`)]))
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc')
        .limit(1)
        .executeTakeFirst()
    );
    if (first?.id === id) {
      found.push(folder);
    }
  }

  return found;
}
