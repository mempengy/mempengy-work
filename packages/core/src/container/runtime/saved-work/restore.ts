// Puts saved work back into a fresh clone: the same branches, the same staged and unstaged changes, the stash. When the remote's history
// was rewritten and the bundle no longer fits, the changed files go on a branch of their own and the person is told.
import { lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import yauzl from 'yauzl';
import { gitExec } from '../../../git';
import type { Manifest } from './snapshot';
import { theme } from '@mempengy/themes/active';

const GIT_TIMEOUT_MS = 300_000;

interface SavedFiles {
  manifest: Manifest;
  files: Map<string, { content: Buffer; mode: number }>;
}

async function readFiles(archive: Uint8Array): Promise<SavedFiles> {
  const zip = await yauzl.fromBufferPromise(Buffer.from(archive), { lazyEntries: true });
  const files: SavedFiles['files'] = new Map();
  let manifest: Manifest | undefined;
  for await (const entry of zip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      chunks.push(chunk as Buffer);
    }

    const content = Buffer.concat(chunks);
    if (entry.fileName === 'manifest.json') {
      manifest = JSON.parse(content.toString()) as Manifest;
    } else {
      files.set(entry.fileName.slice('files/'.length), { content, mode: entry.externalFileAttributes >>> 16 });
    }
  }

  if (!manifest) {
    throw new Error('The saved work has no manifest.');
  }

  return { manifest, files };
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

function writeSaved(folder: string, { manifest, files }: SavedFiles): void {
  for (const path of [...manifest.deleted, ...files.keys()].filter(isInside)) {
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

/** Restores into a repository just cloned (or made). Returns what the person has to be told, if anything. */
export async function restoreInto(folder: string, bundle: string, filesPart: Uint8Array, now = new Date()): Promise<string | undefined> {
  const git = async (args: string[], acceptExitCodes = [0], env?: NodeJS.ProcessEnv) => {
    const { stdout } = await gitExec(folder, args, { timeoutMs: GIT_TIMEOUT_MS, acceptExitCodes, env });

    return stdout;
  };

  const saved = await readFiles(filesPart);
  const { manifest } = saved;

  try {
    await git(['fetch', '-q', '--no-tags', bundle, '+refs/*:refs/restore/*']);
    const tips = [...Object.values(manifest.branches), manifest.index, manifest.worktree, ...manifest.stashes.map((stash) => stash.commit)];
    for (const sha of tips) {
      await git(['cat-file', '-e', `${sha}^{commit}`]);
    }
  } catch {
    return restoreAsBranch(git, folder, saved, now);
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

  // The folder first, then the index alone: what was staged is staged again, and the rest differs from it as it did.
  await git(['read-tree', '--reset', '-u', manifest.worktree]);
  await git(['read-tree', manifest.index]);
  await git(['update-index', '-q', '--refresh'], [0, 1]);
  for (const stash of [...manifest.stashes].reverse()) {
    await git(['stash', 'store', '-m', stash.message, stash.commit]);
  }

  await dropRestoreRefs(git);

  return undefined;
}

type Git = (args: string[], acceptExitCodes?: number[], env?: NodeJS.ProcessEnv) => Promise<string>;

async function dropRestoreRefs(git: Git): Promise<void> {
  const refs = await git(['for-each-ref', '--format=%(refname)', 'refs/restore']);
  for (const ref of refs.split('\n').filter(Boolean)) {
    await git(['update-ref', '-d', ref]);
  }
}

async function restoreAsBranch(git: Git, folder: string, saved: SavedFiles, now: Date): Promise<string> {
  const branch = `pengy/saved-${now
    .toISOString()
    .replace(/[^0-9]/g, '')
    .slice(0, 14)}`;
  await git(['checkout', '-q', '-b', branch]);
  writeSaved(folder, saved);
  await git(['add', '-A']);
  const identity = {
    GIT_AUTHOR_NAME: theme.brand.shortName,
    GIT_AUTHOR_EMAIL: 'pengy@localhost',
    GIT_COMMITTER_NAME: theme.brand.shortName,
    GIT_COMMITTER_EMAIL: 'pengy@localhost'
  };
  await git(['commit', '-q', '--allow-empty', '-m', 'Saved work that no longer fitted the remote history'], [0], identity);
  await dropRestoreRefs(git);

  return `The remote's history changed since your work was saved, so it could not be put back as it was. The files you had changed are on the branch ${branch}. The history of your unpushed commits and the stash could not be restored.`;
}
