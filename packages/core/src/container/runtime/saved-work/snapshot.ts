// What one repository holds that nowhere else does, written down without touching it: a temporary repository that borrows its objects
// takes the new commits and refs, and a copy of its index takes the additions.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isWithin } from '../../../folder-access';
import yazl from 'yazl';
import { gitExec } from '../../../git';
import { theme } from '@mempengy/themes/active';

export const SAVE_LIMITS = { bytes: 200_000_000, folders: 200_000 };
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

/** One working tree as it is: the repository's own folder, or a linked worktree of it. */
export interface TreeState {
  /** The branch checked out, or null when HEAD is detached. */
  branch: string | null;
  /** The commit checked out, or null before the first one. */
  head: string | null;
  /** Commits that hold what was staged and what was in the folder. */
  index: string;
  worktree: string;
  /** Paths that differ from what the remote already had: their content is in the part, or they were deleted. */
  changed: string[];
  deleted: string[];
}

/**
 * A linked worktree. It is made again at the same place, since what works in it knows it by its path: relative to the repository's
 * folder when it is inside it, else absolute.
 */
export interface WorktreeState extends TreeState {
  path: string;
}

/** What restoring needs beside the bundle. It travels in the part that holds the changed files. */
export interface Manifest extends TreeState {
  worktrees: WorktreeState[];
  branches: Record<string, string>;
  /** Stash entries, the newest first. */
  stashes: { commit: string; message: string }[];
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

/**
 * The repositories in a project's folder, however deep. `node_modules` is not searched: it is ignored, and ignored files are not
 * kept. A linked worktree is saved with the repository it belongs to.
 */
export function findRepositories(root: string, limit = SAVE_LIMITS.folders): Found {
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
    const marker = entries.find((entry) => entry.name === '.git');
    if (marker) {
      const owner = ownerOfWorktree(join(dir, '.git'));
      if (!owner) {
        repositories.push(relative(root, dir) || '.');
      } else if (!isWithin(owner, root)) {
        notSaved.push(`${relative(root, dir) || '.'} is a worktree of a repository outside the project, so its work is not saved.`);
      }
    } else if (isBareRepository(entries.map((entry) => entry.name))) {
      notSaved.push(`${relative(root, dir) || '.'} is a bare repository, which is not saved.`);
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

/** Git on the repository itself, only reading; and on the temporary one that stands beside it. */
interface Gits {
  real: Run;
  apart: Run;
}

const runIn =
  (folder: string): Run =>
  async (args, options = {}) => {
    const { stdout } = await gitExec(folder, args, { timeoutMs: GIT_TIMEOUT_MS, ...options });

    return stdout;
  };

/** The paths of the repository's linked worktrees that are there. The first entry git lists is the repository's own folder. */
async function linkedWorktrees(folder: string): Promise<string[]> {
  const output = await runIn(folder)(['worktree', 'list', '--porcelain']);
  const own = realpathSync(folder);

  return output
    .split('\n\n')
    .slice(1)
    .flatMap((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1];

      return path && !/^(bare|prunable)/m.test(block) && existsSync(join(path, '.git')) && realpathSync(path) !== own ? [path] : [];
    });
}

/** Git on a working tree of the repository, writing into the temporary repository with a copy of that tree's index. */
async function openTree(folder: string, shadow: string, index: string): Promise<Gits> {
  const real = runIn(folder);
  const gitDir = await real(['rev-parse', '--git-dir']);
  const own = join(resolve(folder, gitDir.trim()), 'index');
  if (existsSync(own)) {
    copyFileSync(own, index);
  }

  const env = { ...IDENTITY, GIT_INDEX_FILE: index, GIT_DIR: shadow, GIT_WORK_TREE: folder };

  return { real, apart: (args, options = {}) => real(args, { ...options, env: { ...env, ...options.env } }) };
}

/** Makes the temporary repository: it borrows the real one's objects and configuration, and takes everything that is written. */
async function openShadow(folder: string, nested: string[], scratch: string): Promise<string> {
  const real = runIn(folder);
  const commonDirOutput = await real(['rev-parse', '--git-common-dir']);
  const commonDir = resolve(folder, commonDirOutput.trim());
  const shadow = join(scratch, 'repository');
  mkdirSync(scratch, { recursive: true });
  await real(['init', '-q', '--bare', shadow]);
  writeFileSync(join(shadow, 'objects', 'info', 'alternates'), `${join(commonDir, 'objects')}\n`);
  writeFileSync(join(shadow, 'config'), `[core]\n\tbare = false\n\trepositoryformatversion = 0\n[include]\n\tpath = ${join(commonDir, 'config')}\n`);
  mkdirSync(join(shadow, 'info'), { recursive: true });
  const excluded = existsSync(join(commonDir, 'info', 'exclude')) ? readFileSync(join(commonDir, 'info', 'exclude'), 'utf8') : '';
  const escaped = nested.map((path) => `/${path.replace(/[*?[\\]/g, '\\$&')}/`);
  writeFileSync(join(shadow, 'info', 'exclude'), `${excluded}\n${escaped.join('\n')}\n`);

  return shadow;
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
  const stashList = await real(['stash', 'list', '--format=%H %gs']);
  const stashes = lines(stashList).map((line) => ({ commit: line.slice(0, line.indexOf(' ')), message: line.slice(line.indexOf(' ') + 1) }));
  const remoteRefs = await real(['for-each-ref', '--format=%(objectname)', 'refs/remotes']);
  const remoteUrl = await real(['config', '--get', 'remote.origin.url'], { acceptExitCodes: [0, 1] });

  return {
    branches,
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

/** A working tree with what it has checked out and holds. */
interface Tree {
  gits: Gits;
  folder: string;
  branch: string | null;
  head: string | null;
  staged: string;
  inFolder: string;
}

async function lookAt(gits: Gits, folder: string): Promise<Tree> {
  const branchName = await gits.real(['symbolic-ref', '--short', '-q', 'HEAD'], { acceptExitCodes: [0, 1] });
  const headSha = await gits.real(['rev-parse', '-q', '--verify', 'HEAD'], { acceptExitCodes: [0, 1] });
  const trees = await writeTrees(gits);

  return { gits, folder, branch: branchName.trim() || null, head: headSha.trim() || null, ...trees };
}

/** Whether anything here is nowhere else. A linked worktree has to be made again, whatever it holds. */
async function isUnsaved(main: Tree, { branches, stashes }: Refs, linked: Tree[]): Promise<boolean> {
  const { gits, head } = main;
  const tips = [...new Set([...Object.values(branches), ...(head ? [head] : [])])];
  const unpushed = tips.length ? await gits.real(['rev-list', '--count', ...tips, '--not', '--remotes']) : '0';
  const committed = head ? await gits.real(['rev-parse', `${head}^{tree}`]) : await emptyTree(gits);

  return linked.length > 0 || unpushed.trim() !== '0' || stashes.length > 0 || main.staged !== committed.trim() || main.inFolder !== committed.trim();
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

async function stateOfTree({ gits, branch, head, staged, inFolder }: Tree): Promise<TreeState> {
  const commitOf = async (tree: string) => {
    const commit = await gits.apart(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'saved work']);

    return commit.trim();
  };

  const index = await commitOf(staged);
  const worktree = await commitOf(inFolder);
  const base = await pushedBase(gits, head);
  const output = await gits.apart(['diff-tree', '-r', '-z', '--no-renames', '--name-status', base, inFolder]);
  const difference = names(output);
  const changed: string[] = [];
  const deleted: string[] = [];
  for (let i = 0; i < difference.length; i += 2) {
    (difference[i] === 'D' ? deleted : changed).push(difference[i + 1]);
  }

  return { branch, head, index, worktree, changed, deleted };
}

interface Writing {
  scratch: string;
  limit: number;
}

/** Each working tree's folder with the prefix its files have in the part. */
const filePlaces = (folder: string, manifest: Manifest) => [
  { folder, prefix: 'files/', changed: manifest.changed },
  ...manifest.worktrees.map((tree, i) => ({ folder: resolve(folder, tree.path), prefix: `worktrees/${i}/`, changed: tree.changed }))
];

/** The two parts: the bundle of what no remote has, and the changed files. */
async function writeParts(gits: Gits, manifest: Manifest, onRemote: string[], folder: string, { scratch, limit }: Writing) {
  const sizes = filePlaces(folder, manifest).flatMap((place) =>
    place.changed.map((path) => ({ path: join(relative(folder, place.folder), path), bytes: sizeOf(join(place.folder, path)) }))
  );
  if (sizes.reduce((sum, file) => sum + file.bytes, 0) > limit) {
    throw tooLarge(sizes, limit);
  }

  const { branches, stashes } = manifest;
  const tipsOf = (name: string, { head, index, worktree }: TreeState): [string, string][] => [
    [`refs/saved/${name}index`, index],
    [`refs/saved/${name}worktree`, worktree],
    ...(head ? [[`refs/saved/${name}head`, head] as [string, string]] : [])
  ];
  const tips: [string, string][] = [
    ...Object.entries(branches).map(([name, sha]): [string, string] => [`refs/heads/${name}`, sha]),
    ...stashes.map(({ commit }, i): [string, string] => [`refs/stashes/${i}`, commit]),
    ...tipsOf('', manifest),
    ...manifest.worktrees.flatMap((tree, i) => tipsOf(`worktrees/${i}/`, tree))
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
 * Looks at one repository, its linked worktrees with it. Returns nothing when everything in it is on its remote. `nested` are the
 * repositories inside it, which are saved on their own. `scratch` is a folder that is not there yet and is removed by `dispose`.
 */
export async function takeSnapshot(folder: string, nested: string[], scratch: string, limits = SAVE_LIMITS): Promise<Snapshot | undefined> {
  const dispose = () => rmSync(scratch, { recursive: true, force: true });
  try {
    const paths = await linkedWorktrees(folder);
    // A worktree inside the folder is not part of the folder's own files.
    const inside = paths.filter((path) => isWithin(path, folder)).map((path) => relative(folder, path));
    const shadow = await openShadow(folder, [...nested, ...inside], scratch);
    const main = await lookAt(await openTree(folder, shadow, join(scratch, 'index')), folder);
    const linked: Tree[] = [];
    for (const [i, path] of paths.entries()) {
      linked.push(await lookAt(await openTree(path, shadow, join(scratch, `index-${i}`)), path));
    }

    const refs = await readRefs(main.gits);
    if (!(await isUnsaved(main, refs, linked))) {
      dispose();

      return undefined;
    }

    const { branches, stashes, onRemote, remoteUrl } = refs;
    const worktrees: WorktreeState[] = [];
    for (const tree of linked) {
      worktrees.push({ path: isWithin(tree.folder, folder) ? relative(folder, tree.folder) : tree.folder, ...(await stateOfTree(tree)) });
    }

    const manifest: Manifest = { ...(await stateOfTree(main)), branches, stashes, worktrees };
    const contents = [main, ...linked].map((tree) => [tree.folder, tree.branch, tree.head, tree.staged, tree.inFolder]);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([contents, branches, stashes, onRemote, remoteUrl]))
      .digest('hex');
    const write = () => writeParts(main.gits, manifest, onRemote, folder, { scratch, limit: limits.bytes });

    return { manifest, remoteUrl, fingerprint, dispose, write };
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
  for (const { folder: from, prefix, changed } of filePlaces(folder, manifest)) {
    for (const path of changed) {
      const file = join(from, path);
      if (!existsSync(file) && !isLink(file)) {
        continue;
      }

      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) {
        zip.addBuffer(Buffer.from(readlinkSync(file)), `${prefix}${path}`, { mode: 0o120000 });
      } else if (statSync(file).isFile()) {
        zip.addBuffer(readFileSync(file), `${prefix}${path}`, { mode: stat.mode & 0o111 ? 0o100755 : 0o100644 });
      }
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
