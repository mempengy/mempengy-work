// The git repositories in a project's folder.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isWithin } from '../../../folder-access';

/** The most folders searched: far more than a project has beside what it installs. */
export const SEARCHED_FOLDERS = 200_000;

export interface Found {
  /** The repositories in the folder, the folder itself first. Each path is relative, `.` for the folder. */
  repositories: string[];
  /** What holds git data and is not saved, each in a sentence for the person. */
  notSaved: string[];
}

/** The repository a `.git` file of a linked worktree belongs to, or nothing for a submodule and the like. */
function ownerOfWorktree(marker: string): string | undefined {
  if (!lstatSync(marker).isFile()) {
    return undefined;
  }

  const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(marker, 'utf8'))?.[1].trim();
  const match = gitDir && /^(.+)[/\\]worktrees[/\\][^/\\]+$/.exec(resolve(marker, '..', gitDir));

  return match ? match[1] : undefined;
}

const isBareRepository = (names: string[]) => ['HEAD', 'objects', 'refs', 'config'].every((name) => names.includes(name));

/** What one folder is: a repository to save, something that is said to be left out, or neither. */
function lookAt(root: string, dir: string, names: string[]): { repository?: string; notSaved?: string; isSearched: boolean } {
  const path = relative(root, dir) || '.';
  if (!names.includes('.git')) {
    return isBareRepository(names) ? { notSaved: `${path} is a bare repository, which is not saved.`, isSearched: false } : { isSearched: true };
  }

  const owner = ownerOfWorktree(join(dir, '.git'));
  if (!owner) {
    return { repository: path, isSearched: true };
  }

  // Git writes canonical paths even when the project was opened through a symlink (macOS /var).
  return isWithin(owner, realpathSync(root))
    ? { isSearched: true }
    : { notSaved: `${path} is a worktree of a repository outside the project, so its work is not saved.`, isSearched: true };
}

/**
 * The repositories in a project's folder, however deep. `node_modules` is not searched: it is ignored, and ignored files are not
 * kept. A linked worktree is saved with the repository it belongs to.
 */
export function findRepositories(root: string, limit = SEARCHED_FOLDERS): Found {
  const repositories: string[] = [];
  const notSaved: string[] = [];
  const pending = existsSync(root) ? [root] : [];
  let searched = 0;
  while (pending.length) {
    if (++searched > limit) {
      notSaved.push(`The project has more than ${limit} folders, so repositories beyond that were not looked for.`);
      break;
    }

    const dir = pending.shift()!;
    const entries = readdirSync(dir, { withFileTypes: true });
    const {
      repository,
      notSaved: left,
      isSearched
    } = lookAt(
      root,
      dir,
      entries.map((entry) => entry.name)
    );
    repositories.push(...(repository ? [repository] : []));
    notSaved.push(...(left ? [left] : []));
    if (!isSearched) {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        pending.push(join(dir, entry.name));
      }
    }
  }

  return { repositories, notSaved };
}
