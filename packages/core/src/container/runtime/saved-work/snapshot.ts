// What one repository holds that nowhere else does, written down without touching it: a temporary repository that borrows its objects
// takes the new commits and refs, and a copy of its index takes the additions.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import yazl from 'yazl';
import { gitExec } from '../../../git';
import { theme } from '@mempengy/themes/active';

export const SAVE_LIMITS = { bytes: 200_000_000, depth: 4 };
const GIT_TIMEOUT_MS = 300_000;
const IDENTITY = {
  GIT_AUTHOR_NAME: theme.brand.shortName,
  GIT_AUTHOR_EMAIL: 'pengy@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: theme.brand.shortName,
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

/** Git on the repository itself, only reading; and on the temporary one that stands beside it. */
interface Gits {
  real: Run;
  apart: Run;
}

/** Makes the temporary repository: it borrows the real one's objects and configuration, and takes everything that is written. */
async function openShadow(folder: string, nested: string[], scratch: string): Promise<Gits> {
  const real: Run = async (args, options = {}) => {
    const { stdout } = await gitExec(folder, args, { timeoutMs: GIT_TIMEOUT_MS, ...options });

    return stdout;
  };

  const gitDirOutput = await real(['rev-parse', '--git-dir']);
  const commonDirOutput = await real(['rev-parse', '--git-common-dir']);
  const gitDir = resolve(folder, gitDirOutput.trim());
  const commonDir = resolve(folder, commonDirOutput.trim());
  const shadow = join(scratch, 'repository');
  const index = join(scratch, 'index');
  mkdirSync(scratch, { recursive: true });
  await real(['init', '-q', '--bare', shadow]);
  writeFileSync(join(shadow, 'objects', 'info', 'alternates'), `${join(commonDir, 'objects')}\n`);
  writeFileSync(join(shadow, 'config'), `[core]\n\tbare = false\n\trepositoryformatversion = 0\n[include]\n\tpath = ${join(commonDir, 'config')}\n`);
  mkdirSync(join(shadow, 'info'), { recursive: true });
  const excluded = existsSync(join(commonDir, 'info', 'exclude')) ? readFileSync(join(commonDir, 'info', 'exclude'), 'utf8') : '';
  const escaped = nested.map((path) => `/${path.replace(/[*?[\\]/g, '\\$&')}/`);
  writeFileSync(join(shadow, 'info', 'exclude'), `${excluded}\n${escaped.join('\n')}\n`);
  if (existsSync(join(gitDir, 'index'))) {
    copyFileSync(join(gitDir, 'index'), index);
  }

  const env = { ...IDENTITY, GIT_INDEX_FILE: index, GIT_DIR: shadow, GIT_WORK_TREE: folder };

  return { real, apart: (args, options = {}) => real(args, { ...options, env: { ...env, ...options.env } }) };
}

/** What the repository points at now. */
async function readRefs({ real }: Gits) {
  const branchRefs = await real(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads']);
  const branches = Object.fromEntries(
    lines(branchRefs).map((line) => {
      const [sha, ref] = line.split(' ');

      return [ref.slice('refs/heads/'.length), sha];
    })
  );
  const branchName = await real(['symbolic-ref', '--short', '-q', 'HEAD'], { acceptExitCodes: [0, 1] });
  const headSha = await real(['rev-parse', '-q', '--verify', 'HEAD'], { acceptExitCodes: [0, 1] });
  const stashList = await real(['stash', 'list', '--format=%H %gs']);
  const stashes = lines(stashList).map((line) => ({ commit: line.slice(0, line.indexOf(' ')), message: line.slice(line.indexOf(' ') + 1) }));
  const remoteRefs = await real(['for-each-ref', '--format=%(objectname)', 'refs/remotes']);
  const remoteUrl = await real(['config', '--get', 'remote.origin.url'], { acceptExitCodes: [0, 1] });

  return {
    branches,
    branch: branchName.trim() || null,
    head: headSha.trim() || null,
    stashes,
    onRemote: lines(remoteRefs).sort(),
    remoteUrl: remoteUrl.trim()
  };
}

type Refs = Awaited<ReturnType<typeof readRefs>>;

/** The staged files and the files of the folder, as trees. */
async function writeTrees({ apart }: Gits) {
  // A merge that stopped on conflicts has no tree to write: the files are taken as they are, marks and all.
  const conflicts = await apart(['ls-files', '-u', '-z']);
  const unmerged = [...new Set(names(conflicts).map((line) => line.slice(line.indexOf('\t') + 1)))];
  if (unmerged.length) {
    await apart(['add', '-A', '--', ...unmerged]);
  }

  const staged = await apart(['write-tree']);
  await apart(['add', '-A']);
  const inFolder = await apart(['write-tree']);

  return { staged: staged.trim(), inFolder: inFolder.trim() };
}

async function emptyTree({ apart }: Gits): Promise<string> {
  const tree = await apart(['hash-object', '-t', 'tree', '/dev/null']);

  return tree.trim();
}

/** Whether anything here is nowhere else. */
async function isUnsaved(gits: Gits, { branches, head, stashes }: Refs, trees: { staged: string; inFolder: string }): Promise<boolean> {
  const tips = [...new Set([...Object.values(branches), ...(head ? [head] : [])])];
  const unpushed = tips.length ? await gits.real(['rev-list', '--count', ...tips, '--not', '--remotes']) : '0';
  const committed = head ? await gits.real(['rev-parse', `${head}^{tree}`]) : await emptyTree(gits);

  return unpushed.trim() !== '0' || stashes.length > 0 || trees.staged !== committed.trim() || trees.inFolder !== committed.trim();
}

/**
 * The last commit the remote has on the way to `head`, so that the files of unpushed commits are kept as files too. The empty tree for a
 * history that was made wholly here.
 */
async function pushedBase(gits: Gits, head: string | null): Promise<string> {
  if (head) {
    const output = await gits.real(['rev-list', '--boundary', head, '--not', '--remotes']);
    const ahead = lines(output);
    // Nothing ahead: the remote has `head` itself. Otherwise the boundary, which a history made wholly here does not have.
    const pushed = ahead.length ? ahead.find((line) => line.startsWith('-'))?.slice(1) : head;
    if (pushed) {
      return pushed;
    }
  }

  return emptyTree(gits);
}

async function makeManifest(gits: Gits, { branch, head, branches, stashes }: Refs, trees: { staged: string; inFolder: string }): Promise<Manifest> {
  const commitOf = async (tree: string) => {
    const commit = await gits.apart(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'saved work']);

    return commit.trim();
  };

  const index = await commitOf(trees.staged);
  const worktree = await commitOf(trees.inFolder);
  const base = await pushedBase(gits, head);
  const output = await gits.apart(['diff-tree', '-r', '-z', '--no-renames', '--name-status', base, trees.inFolder]);
  const difference = names(output);
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let i = 0; i < difference.length; i += 2) {
    (difference[i] === 'D' ? deleted : changed).push(difference[i + 1]);
  }

  return { branch, head, branches, stashes, index, worktree, changed, deleted };
}

interface Writing {
  folder: string;
  scratch: string;
  limit: number;
}

/** The two parts: the bundle of what no remote has, and the changed files. */
async function writeParts(gits: Gits, manifest: Manifest, onRemote: string[], { folder, scratch, limit }: Writing) {
  const sizes = manifest.changed.map((path) => ({ path, bytes: sizeOf(join(folder, path)) }));
  if (sizes.reduce((sum, file) => sum + file.bytes, 0) > limit) {
    throw tooLarge(sizes, limit);
  }

  const { branches, stashes, head, index, worktree } = manifest;
  const tips: [string, string][] = [
    ...Object.entries(branches).map(([name, sha]): [string, string] => [`refs/heads/${name}`, sha]),
    ...stashes.map(({ commit }, i): [string, string] => [`refs/stashes/${i}`, commit]),
    ['refs/saved/index', index],
    ['refs/saved/worktree', worktree],
    ...(head ? [['refs/saved/head', head] as [string, string]] : [])
  ];
  for (const [ref, sha] of tips) {
    await gits.apart(['update-ref', ref, sha]);
  }

  const file = join(scratch, 'bundle');
  // What a remote has is left out: the clone brings it.
  await gits.apart(['bundle', 'create', '-q', file, ...tips.map(([ref]) => ref), '--not', ...new Set(onRemote)]);
  const bundle = readFileSync(file);
  const files = await zipFiles(folder, manifest);
  if (bundle.length + files.length > limit) {
    throw tooLarge(sizes, limit);
  }

  return { bundle, files };
}

/**
 * Looks at one repository. Returns nothing when everything in it is on its remote. `nested` are the repositories inside it, which are
 * saved on their own. `scratch` is a folder that is not there yet and is removed by `dispose`.
 */
export async function takeSnapshot(folder: string, nested: string[], scratch: string, limits = SAVE_LIMITS): Promise<Snapshot | undefined> {
  const dispose = () => rmSync(scratch, { recursive: true, force: true });
  try {
    const gits = await openShadow(folder, nested, scratch);
    const refs = await readRefs(gits);
    const trees = await writeTrees(gits);
    if (!(await isUnsaved(gits, refs, trees))) {
      dispose();

      return undefined;
    }

    const manifest = await makeManifest(gits, refs, trees);
    const { branch, head, branches, stashes, onRemote, remoteUrl } = refs;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([branch, head, branches, stashes, trees, onRemote, remoteUrl]))
      .digest('hex');

    return { manifest, remoteUrl, fingerprint, dispose, write: () => writeParts(gits, manifest, onRemote, { folder, scratch, limit: limits.bytes }) };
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
