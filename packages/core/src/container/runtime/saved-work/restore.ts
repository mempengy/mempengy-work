// Puts saved work back into a fresh clone: the same branches, the same staged and unstaged changes, the stash. When the remote's history
// was rewritten and the bundle no longer fits, the changed files go on a branch of their own and the person is told.
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import yauzl from 'yauzl';
import { gitExec } from '../../../git';
import type { Manifest, TreeState } from './snapshot';
import { theme } from '@mempengy/themes/active';

const GIT_TIMEOUT_MS = 300_000;

type Files = Map<string, { content: Buffer; mode: number }>;

interface SavedFiles {
  manifest: Manifest;
  files: Files;
  /** The changed files of each linked worktree, in the manifest's order. */
  worktreeFiles: Files[];
}

async function readFiles(archive: Uint8Array): Promise<SavedFiles> {
  const zip = await yauzl.fromBufferPromise(Buffer.from(archive), { lazyEntries: true });
  const places = new Map<string, Files>();
  let manifest: Manifest | undefined;
  for await (const entry of zip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      chunks.push(chunk as Buffer);
    }

    const content = Buffer.concat(chunks);
    if (entry.fileName === 'manifest.json') {
      manifest = JSON.parse(content.toString()) as Manifest;
      continue;
    }

    const [, place, path] = /^(files|worktrees\/\d+)\/(.+)$/.exec(entry.fileName) ?? [];
    if (place) {
      const files = places.get(place) ?? new Map();
      places.set(place, files.set(path, { content, mode: entry.externalFileAttributes >>> 16 }));
    }
  }

  if (!manifest) {
    throw new Error('The saved work has no manifest.');
  }

  const worktreeFiles = (manifest.worktrees ?? []).map((_, i) => places.get(`worktrees/${i}`) ?? new Map());

  return { manifest, files: places.get('files') ?? new Map(), worktreeFiles };
}

/** A path of the repository's own: never outside it, never into `.git`. */
function isInside(path: string): boolean {
  const parts = posix.normalize(path).split('/');

  return !posix.isAbsolute(path) && !parts.includes('..') && !parts.some((part) => part.toLowerCase() === '.git');
}

/** Whether a folder on the way is a link, which would lead a write elsewhere. */
function passesLink(root: string, path: string): boolean {
  let current = root;
  for (const part of path.split('/').slice(0, -1)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

function writeSaved(folder: string, { deleted }: TreeState, files: Files): void {
  for (const path of [...deleted, ...files.keys()].filter(isInside)) {
    if (!passesLink(folder, path)) {
      rmSync(join(folder, path), { recursive: true, force: true });
    }
  }

  for (const [path, { content, mode }] of files) {
    if (!isInside(path) || passesLink(folder, path)) {
      continue;
    }

    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    if ((mode & 0o170000) === 0o120000) {
      symlinkSync(content.toString(), target);
    } else {
      writeFileSync(target, content);
      chmodSync(target, mode & 0o111 ? 0o755 : 0o644);
    }
  }
}

type Git = (args: string[], acceptExitCodes?: number[], env?: NodeJS.ProcessEnv) => Promise<string>;

const gitIn =
  (folder: string): Git =>
  async (args, acceptExitCodes = [0], env) => {
    const { stdout } = await gitExec(folder, args, { timeoutMs: GIT_TIMEOUT_MS, acceptExitCodes, env });

    return stdout;
  };

export interface Restored {
  /** What the person has to be told, if anything. */
  note?: string;
  /**
   * Makes the linked worktrees. To be called once the repository is where it stays, since a worktree and its repository know each
   * other by their paths. `folder` is where the repository is by then.
   */
  addWorktrees(folder: string): Promise<string[]>;
}

/** The folder first, then the index alone: what was staged is staged again, and the rest differs from it as it did. */
async function putTree(git: Git, { index, worktree }: TreeState): Promise<void> {
  await git(['read-tree', '--reset', '-u', worktree]);
  await git(['read-tree', index]);
  await git(['update-index', '-q', '--refresh'], [0, 1]);
}

/** A folder that stands where a worktree was is kept beside it. */
function moveAside(path: string): string | undefined {
  if (!existsSync(path) || !readdirSync(path).length) {
    return undefined;
  }

  const aside = `${path}.previous-${Date.now()}`;
  renameSync(path, aside);

  return `A folder already stood at ${path}; it was moved to ${aside}.`;
}

/** Restores into a repository just cloned (or made). */
export async function restoreInto(folder: string, bundle: string, filesPart: Uint8Array, now = new Date()): Promise<Restored> {
  const git = gitIn(folder);
  const saved = await readFiles(filesPart);
  const { manifest } = saved;
  const worktrees = manifest.worktrees ?? [];

  try {
    await git(['fetch', '-q', '--no-tags', bundle, '+refs/*:refs/restore/*']);
    const tips = [...Object.values(manifest.branches), ...manifest.stashes.map((stash) => stash.commit)];
    for (const sha of [...tips, ...[manifest, ...worktrees].flatMap((tree) => [tree.index, tree.worktree])]) {
      await git(['cat-file', '-e', `${sha}^{commit}`]);
    }
  } catch {
    return restoreAsBranch(folder, saved, now);
  }

  for (const [branch, sha] of Object.entries(manifest.branches)) {
    await git(['update-ref', `refs/heads/${branch}`, sha]);
    const upstream = await git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`], [0, 1]);
    if (upstream.trim()) {
      await git(['branch', '-q', `--set-upstream-to=origin/${branch}`, branch]);
    }
  }

  if (manifest.branch) {
    await git(['symbolic-ref', 'HEAD', `refs/heads/${manifest.branch}`]);
  } else if (manifest.head) {
    await git(['update-ref', '--no-deref', 'HEAD', manifest.head]);
  }

  await putTree(git, manifest);
  for (const stash of [...manifest.stashes].reverse()) {
    await git(['stash', 'store', '-m', stash.message, stash.commit]);
  }

  return {
    async addWorktrees(at) {
      const notes: string[] = [];
      const main = gitIn(at);
      for (const tree of worktrees) {
        const path = resolve(at, tree.path);
        const note = moveAside(path);
        notes.push(...(note ? [note] : []));
        const start = tree.branch ? [path, tree.branch] : ['--detach', path, ...(tree.head ? [tree.head] : [])];
        await main(['worktree', 'add', '-q', '--no-checkout', '--force', ...start]);
        await putTree(gitIn(path), tree);
      }

      await dropRestoreRefs(main);

      return notes;
    }
  };
}

async function dropRestoreRefs(git: Git): Promise<void> {
  const refs = await git(['for-each-ref', '--format=%(refname)', 'refs/restore']);
  for (const ref of refs.split('\n').filter(Boolean)) {
    await git(['update-ref', '-d', ref]);
  }
}

const identity = {
  GIT_AUTHOR_NAME: theme.brand.shortName,
  GIT_AUTHOR_EMAIL: 'pengy@localhost',
  GIT_COMMITTER_NAME: theme.brand.shortName,
  GIT_COMMITTER_EMAIL: 'pengy@localhost'
};

async function commitSaved(folder: string, tree: TreeState, files: Files): Promise<void> {
  const git = gitIn(folder);
  writeSaved(folder, tree, files);
  await git(['add', '-A']);
  await git(['commit', '-q', '--allow-empty', '-m', 'Saved work that no longer fitted the remote history'], [0], identity);
}

async function restoreAsBranch(folder: string, { manifest, files, worktreeFiles }: SavedFiles, now: Date): Promise<Restored> {
  const git = gitIn(folder);
  const branch = `pengy/saved-${now
    .toISOString()
    .replace(/[^0-9]/g, '')
    .slice(0, 14)}`;
  await git(['checkout', '-q', '-b', branch]);
  await commitSaved(folder, manifest, files);

  return {
    note: `The remote's history changed since your work was saved, so it could not be put back as it was. The files you had changed are on the branch ${branch}. The history of your unpushed commits and the stash could not be restored.`,
    async addWorktrees(at) {
      const notes: string[] = [];
      for (const [i, tree] of (manifest.worktrees ?? []).entries()) {
        const path = resolve(at, tree.path);
        const note = moveAside(path);
        notes.push(...(note ? [note] : []));
        // The branch it had is made again, from what the remote has now.
        const name = tree.branch ?? `${branch}-${i + 1}`;
        await gitIn(at)(['worktree', 'add', '-q', '--force', '-B', name, path, 'HEAD']);
        await commitSaved(path, tree, worktreeFiles[i]);
      }

      await dropRestoreRefs(gitIn(at));

      return notes;
    }
  };
}
