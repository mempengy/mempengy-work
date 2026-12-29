// What one repository holds that nowhere else does, written down without touching it: a temporary repository that borrows its objects
// takes the new commits and refs, and a copy of its index takes the additions.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import yazl from 'yazl';
import { gitExec } from '../../../git';

export const SAVE_LIMITS = { bytes: 200_000_000, depth: 4 };
const GIT_TIMEOUT_MS = 300_000;
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Pengy',
  GIT_AUTHOR_EMAIL: 'pengy@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Pengy',
  GIT_COMMITTER_EMAIL: 'pengy@localhost',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
};

/** Told to the person as it is. */
export class SaveRefused extends Error {
  override readonly name = 'SaveRefused';
}

/** What restoring needs beside the bundle. It travels in the part that holds the changed files. */
export interface Manifest {
  /** The branch checked out, or null when HEAD is detached. */
  branch: string | null;
  /** The commit checked out, or null before the first one. */
  head: string | null;
  branches: Record<string, string>;
  /** Stash entries, the newest first. */
  stashes: { commit: string; message: string }[];
  /** Commits that hold what was staged and what was in the folder. */
  index: string;
  worktree: string;
  /** Paths that differ from what the remote already had: their content is in the part, or they were deleted. */
  changed: string[];
  deleted: string[];
}

export interface Snapshot {
  manifest: Manifest;
  remoteUrl: string;
  /** Tells whether anything changed since it was last saved. */
  fingerprint: string;
  /** Writes the two parts. Only asked for when the fingerprint is new. */
  write(): Promise<{ bundle: Uint8Array; files: Uint8Array }>;
  dispose(): void;
}

type Run = (args: string[], options?: { env?: NodeJS.ProcessEnv; acceptExitCodes?: number[] }) => Promise<string>;

const lines = (text: string) => text.split('\n').filter(Boolean);
const names = (text: string) => text.split('\0').filter(Boolean);

/** The repositories in a project's folder, the folder itself first. Each path is relative, `.` for the folder. */
export function findRepositories(root: string, depth = SAVE_LIMITS.depth): string[] {
  const found: string[] = [];
  const look = (dir: string, level: number) => {
    if (existsSync(join(dir, '.git'))) {
      found.push(relative(root, dir) || '.');
    }

    if (level >= depth) {
      return;
    }

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        look(join(dir, entry.name), level + 1);
      }
    }
  };

  if (existsSync(root)) {
    look(root, 0);
  }

  return found;
}

/**
 * Looks at one repository. Returns nothing when everything in it is on its remote. `nested` are the repositories inside it, which are
 * saved on their own. `scratch` is a folder that is not there yet and is removed by `dispose`.
 */
export async function takeSnapshot(folder: string, nested: string[], scratch: string, limits = SAVE_LIMITS): Promise<Snapshot | undefined> {
  const real: Run = async (args, options = {}) => (await gitExec(folder, args, { timeoutMs: GIT_TIMEOUT_MS, ...options })).stdout;
  const gitDir = resolve(folder, (await real(['rev-parse', '--git-dir'])).trim());
  const commonDir = resolve(folder, (await real(['rev-parse', '--git-common-dir'])).trim());
  const shadow = join(scratch, 'repository');
  const index = join(scratch, 'index');
  const dispose = () => rmSync(scratch, { recursive: true, force: true });
  try {
    mkdirSync(scratch, { recursive: true });
    await real(['init', '-q', '--bare', shadow]);
    writeFileSync(join(shadow, 'objects', 'info', 'alternates'), `${join(commonDir, 'objects')}\n`);
    writeFileSync(join(shadow, 'config'), `[core]\n\tbare = false\n\trepositoryformatversion = 0\n[include]\n\tpath = ${join(commonDir, 'config')}\n`);
    mkdirSync(join(shadow, 'info'), { recursive: true });
    const excluded = existsSync(join(commonDir, 'info', 'exclude')) ? readFileSync(join(commonDir, 'info', 'exclude'), 'utf8') : '';
    writeFileSync(join(shadow, 'info', 'exclude'), `${excluded}\n${nested.map((path) => `/${path.replace(/[*?[\\]/g, '\\$&')}/`).join('\n')}\n`);
    if (existsSync(join(gitDir, 'index'))) {
      copyFileSync(join(gitDir, 'index'), index);
    }

    const env = { ...IDENTITY, GIT_INDEX_FILE: index, GIT_DIR: shadow, GIT_WORK_TREE: folder };
    const apart: Run = (args, options = {}) => real(args, { ...options, env: { ...env, ...options.env } });

    const branches = Object.fromEntries(
      lines(await real(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads'])).map((line) => {
        const [sha, ref] = line.split(' ');

        return [ref.slice('refs/heads/'.length), sha];
      })
    );
    const branch = (await real(['symbolic-ref', '--short', '-q', 'HEAD'], { acceptExitCodes: [0, 1] })).trim() || null;
    const head = (await real(['rev-parse', '-q', '--verify', 'HEAD'], { acceptExitCodes: [0, 1] })).trim() || null;
    const stashes = lines(await real(['stash', 'list', '--format=%H %gs'])).map((line) => ({
      commit: line.slice(0, line.indexOf(' ')),
      message: line.slice(line.indexOf(' ') + 1)
    }));
    const onRemote = lines(await real(['for-each-ref', '--format=%(objectname)', 'refs/remotes']));
    const remoteUrl = (await real(['config', '--get', 'remote.origin.url'], { acceptExitCodes: [0, 1] })).trim();

    // A merge that stopped on conflicts has no tree to write: the files are taken as they are, marks and all.
    const unmerged = [...new Set(names(await apart(['ls-files', '-u', '-z'])).map((line) => line.slice(line.indexOf('\t') + 1)))];
    if (unmerged.length) {
      await apart(['add', '-A', '--', ...unmerged]);
    }

    const stagedTree = (await apart(['write-tree'])).trim();
    await apart(['add', '-A']);
    const folderTree = (await apart(['write-tree'])).trim();
    const headTree = head ? (await real(['rev-parse', `${head}^{tree}`])).trim() : (await apart(['hash-object', '-t', 'tree', '/dev/null'])).trim();

    const unpushed =
      head || Object.keys(branches).length
        ? (await real(['rev-list', '--count', ...new Set([...Object.values(branches), ...(head ? [head] : [])]), '--not', '--remotes'])).trim() !== '0'
        : false;
    const isDirty = stagedTree !== headTree || folderTree !== headTree;
    if (!unpushed && !isDirty && !stashes.length) {
      dispose();

      return undefined;
    }

    const commitOf = async (tree: string) => (await apart(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'saved work'])).trim();
    const indexCommit = await commitOf(stagedTree);
    const worktreeCommit = await commitOf(folderTree);
    // From the last commit the remote has, so that the files of unpushed commits are kept as files too.
    let pushed: string | undefined;
    if (head) {
      const ahead = lines(await real(['rev-list', '--boundary', head, '--not', '--remotes']));
      // Nothing ahead: the remote has `head` itself. Otherwise the boundary, which a history made wholly here does not have.
      pushed = ahead.length ? ahead.find((line) => line.startsWith('-'))?.slice(1) : head;
    }

    const from = pushed ?? (await apart(['hash-object', '-t', 'tree', '/dev/null'])).trim();
    const difference = names(await apart(['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, folderTree]));
    const changed: string[] = [];
    const deleted: string[] = [];
    for (let i = 0; i < difference.length; i += 2) {
      (difference[i] === 'D' ? deleted : changed).push(difference[i + 1]);
    }

    const manifest: Manifest = { branch, head, branches, stashes, index: indexCommit, worktree: worktreeCommit, changed, deleted };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([branch, head, branches, stashes, stagedTree, folderTree, onRemote.sort(), remoteUrl]))
      .digest('hex');

    return {
      manifest,
      remoteUrl,
      fingerprint,
      dispose,
      write: async () => {
        const sizes = changed.map((path) => ({ path, bytes: sizeOf(join(folder, path)) }));
        const total = sizes.reduce((sum, file) => sum + file.bytes, 0);
        if (total > limits.bytes) {
          throw tooLarge(sizes, limits.bytes);
        }

        const tips: [string, string][] = [
          ...Object.entries(branches).map(([name, sha]): [string, string] => [`refs/heads/${name}`, sha]),
          ...stashes.map(({ commit }, i): [string, string] => [`refs/stashes/${i}`, commit]),
          ['refs/saved/index', indexCommit],
          ['refs/saved/worktree', worktreeCommit],
          ...(head ? [['refs/saved/head', head] as [string, string]] : [])
        ];
        for (const [ref, sha] of tips) {
          await apart(['update-ref', ref, sha]);
        }

        const file = join(scratch, 'bundle');
        // What a remote has is left out: the clone brings it.
        await apart(['bundle', 'create', '-q', file, ...tips.map(([ref]) => ref), '--not', ...new Set(onRemote)]);
        const bundle = readFileSync(file);
        const files = await zipFiles(folder, manifest);
        if (bundle.length + files.length > limits.bytes) {
          throw tooLarge(sizes, limits.bytes);
        }

        return { bundle, files };
      }
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

function sizeOf(path: string): number {
  return existsSync(path) ? lstatSync(path).size : 0;
}

function tooLarge(sizes: { path: string; bytes: number }[], limit: number): SaveRefused {
  const megabytes = (bytes: number) => `${Math.ceil(bytes / 1_000_000)} MB`;
  const largest = [...sizes]
    .sort((left, right) => right.bytes - left.bytes)
    .slice(0, 3)
    .map(({ path, bytes }) => `${path} (${megabytes(bytes)})`);

  return new SaveRefused(
    `The unsaved work is over the limit of ${megabytes(limit)} and was not saved. Commit and push it, or remove what need not be kept. Largest files: ${largest.join(', ') || 'none; the unpushed commits are too large'}.`
  );
}

/** The changed files as they are, and the manifest: what is left when the bundle cannot be put back. */
async function zipFiles(folder: string, manifest: Manifest): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json');
  for (const path of manifest.changed) {
    const file = join(folder, path);
    if (!existsSync(file) && !isLink(file)) {
      continue;
    }

    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) {
      zip.addBuffer(Buffer.from(readlinkSync(file)), `files/${path}`, { mode: 0o120000 });
    } else if (statSync(file).isFile()) {
      zip.addBuffer(readFileSync(file), `files/${path}`, { mode: stat.mode & 0o111 ? 0o100755 : 0o100644 });
    }
  }

  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
