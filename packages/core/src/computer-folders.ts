// Checking the folders of a project whose files are on the person's computer. The server cannot look at them: it asks the computer.
import { posix } from 'node:path';
import { copy } from '@mempengy/themes/active';

/** Whether a folder is there on the computer: yes, no, or nothing to ask (no computer is connected), which is taken as yes. */
export type FolderExists = (path: string) => Promise<boolean | undefined>;

/** A path without `..` or a closing slash, so the same folder always reads the same. */
export const cleanFolder = (path: string): string => {
  const normal = posix.normalize(path);

  return normal.length > 1 ? normal.replace(/\/+$/, '') : normal;
};

const within = (path: string, base: string) => path === base || path.startsWith(base.endsWith('/') ? base : `${base}/`);

/**
 * The folders of a project, checked on the computer: each must be an absolute path to a folder that is there, and none may sit inside
 * another. Folders already linked (`known`) are not asked about again. Returns the added folders, cleaned.
 */
export async function checkComputerFolders(main: string | null, extra: string[], known: string[], exists: FolderExists): Promise<string[]> {
  const cleaned = [...new Set(extra.filter(Boolean).map(cleanFolder))];
  const taken: string[] = main ? [cleanFolder(main)] : [];
  for (const folder of [...(main ? [main] : []), ...cleaned]) {
    if (known.includes(folder)) {
      continue;
    }

    if (!posix.isAbsolute(folder) || (await exists(cleanFolder(folder))) === false) {
      throw new Error(copy.system.projects.notFolder(folder));
    }
  }

  for (const folder of cleaned) {
    const clash = taken.find((other) => within(folder, other) || within(other, folder));
    if (clash) {
      throw new Error(copy.system.projects.overlap(posix.basename(folder), clash));
    }

    if (folder === '/') {
      throw new Error(copy.system.projects.cannotAdd(folder));
    }

    taken.push(folder);
  }

  return cleaned;
}
