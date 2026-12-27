import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { copy } from '@mempengy/themes/active';

/** One file a turn changed. Line counts are null for a binary file. */
export interface FileDelta {
  path: string;
  status: 'A' | 'M' | 'D';
  additions: number | null;
  deletions: number | null;
}

/** What one turn did to the folder, between two snapshots. */
export interface TurnDiff {
  files: FileDelta[];
  additions: number;
  deletions: number;
  /** More files changed than are listed. */
  truncated: boolean;
}

/** The snapshots of one turn. `end` is missing while the turn runs (or was cut short). */
export interface TurnTrees {
  start: string | null;
  end: string | null;
}

/**
 * What is saved with the message that started a turn. `start` and `end` belong to the main folder, `root` says which folder that
 * was (absent on turns saved before it was kept), and `folders` holds the same for each added folder.
 */
export interface TurnRecord extends TurnTrees {
  root?: string;
  folders?: Record<string, TurnTrees>;
}

/** The turns that concern each folder, oldest first. `main` stands in for turns that did not record their main folder. */
export function turnsByFolder(main: string, turns: TurnRecord[]): Map<string, TurnTrees[]> {
  const out = new Map<string, TurnTrees[]>();
  const add = (folder: string, turn: TurnTrees, main: boolean) => {
    const list = out.get(folder);
    // An added folder's history begins at the first turn that could snapshot it. The main folder keeps every turn, so that a first
    // message with nothing recorded is refused rather than half restored.
    if (list) {
      list.push({ start: turn.start, end: turn.end });
    } else if (main || turn.start) {
      out.set(folder, [{ start: turn.start, end: turn.end }]);
    }
  };

  for (const turn of turns) {
    add(turn.root ?? main, turn, true);
    for (const [folder, trees] of Object.entries(turn.folders ?? {})) {
      add(folder, trees, false);
    }
  }

  return out;
}

const IGNORED = ['.git', 'node_modules', '.DS_Store', '.venv', 'venv', '__pycache__'];
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_NEW_FILES = 20_000;
const MAX_LISTED = 200;
const GC_EVERY = 25;

export const isTree = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

/**
 * Remembers what a folder looked like at chosen moments, so a chat's file changes can be shown and undone.
 *
 * It keeps a private git repository per folder in app data and points it at the folder. The folder's own `.git`, if it has one,
 * is never read or written, and the folder does not need to be a git repository. A snapshot is a tree hash. When `git` is
 * missing or a folder is too big, snapshots are off for it and `track` returns null.
 */
function statusOf(letter: string): 'A' | 'D' | 'M' {
  if (letter === 'A') {
    return 'A';
  }

  return letter === 'D' ? 'D' : 'M';
}

export class SnapshotStore {
  private ready = new Map<string, Promise<boolean>>();
  private queues = new Map<string, Promise<unknown>>();
  private tracked = 0;

  constructor(
    private dir: string,
    private git = 'git'
  ) {}

  /** A tree hash for the folder as it is now, or null when snapshots are not possible for it. */
  track(workspace: string): Promise<string | null> {
    return this.serial(workspace, async () => {
      if (!(await this.init(workspace))) {
        return null;
      }

      try {
        const listed = await this.run(workspace, ['ls-files', '--others', '--exclude-standard', '-z']);
        const fresh = listed.toString('utf8').split('\0').filter(Boolean);
        if (fresh.length > MAX_NEW_FILES) {
          return null;
        }

        const big = fresh.filter((path) => {
          try {
            return statSync(join(workspace, path)).size > MAX_FILE_BYTES;
          } catch {
            return false;
          }
        });
        if (big.length) {
          appendFileSync(this.excludeFile(workspace), `${big.map((path) => `/${path.replace(/([\\*?[\]!#\s])/g, '\\$1')}`).join('\n')}\n`);
        }

        await this.run(workspace, ['add', '-A', '--', '.']);
        const written = await this.run(workspace, ['write-tree']);
        const tree = written.toString('utf8').trim();
        if (++this.tracked % GC_EVERY === 0) {
          void this.run(workspace, ['gc', '--auto', '--quiet']).catch(() => {});
        }

        return isTree(tree) ? tree : null;
      } catch {
        return null;
      }
    });
  }

  /** What changed between two snapshots. */
  diff(workspace: string, from: string, to: string): Promise<TurnDiff> {
    return this.serial(workspace, async () => {
      if (!(await this.init(workspace)) || !isTree(from) || !isTree(to)) {
        return { files: [], additions: 0, deletions: 0, truncated: false };
      }

      return this.diffNow(workspace, from, to);
    });
  }

  /** The file as it was in a snapshot, as text. Null when it did not exist, is binary, or is too big. */
  async readAt(workspace: string, tree: string, path: string): Promise<string | null> {
    return this.serial(workspace, async () => {
      if (!(await this.init(workspace)) || !isTree(tree)) {
        return null;
      }

      try {
        const buf = await this.run(workspace, ['show', `${tree}:${path}`]);

        return buf.length > MAX_FILE_BYTES || buf.includes(0) ? null : buf.toString('utf8');
      } catch {
        return null;
      }
    });
  }

  /**
   * What putting the folder back to the start of the first turn would change, limited to the files these turns touched.
   * Each file is listed as the folder would end up: A comes back, D is deleted, M is overwritten.
   */
  preview(workspace: string, turns: TurnTrees[]): Promise<FileDelta[]> {
    return this.serial(workspace, async () => {
      const plan = await this.plan(workspace, turns);

      return plan?.files ?? [];
    });
  }

  /** Puts the files these turns touched back as they were at the start of the first one. Returns the files it changed. */
  revert(workspace: string, turns: TurnTrees[]): Promise<FileDelta[]> {
    return this.serial(workspace, async () => {
      const plan = await this.plan(workspace, turns);
      if (!plan) {
        throw new Error(copy.system.chats.filesNotRecorded);
      }

      const root = resolve(workspace);
      const at = new Map(plan.target);
      for (const file of plan.files) {
        const real = resolve(root, file.path);
        if (!real.startsWith(root + sep)) {
          continue;
        }

        const entry = at.get(file.path);
        if (!entry) {
          rmSync(real, { force: true });
          continue;
        }

        if (entry.mode === '160000') {
          continue;
        }

        const blob = await this.run(workspace, ['cat-file', 'blob', entry.sha]);
        mkdirSync(dirname(real), { recursive: true });
        rmSync(real, { force: true, recursive: true });
        if (entry.mode === '120000') {
          symlinkSync(blob.toString('utf8'), real);
        } else {
          writeFileSync(real, blob);
          chmodSync(real, entry.mode === '100755' ? 0o755 : 0o644);
        }
      }

      return plan.files;
    });
  }

  /** Whether snapshots can be taken for this folder at all. */
  available(workspace: string): Promise<boolean> {
    return this.serial(workspace, () => this.init(workspace));
  }

  // ---- internals ----

  private async plan(workspace: string, turns: TurnTrees[]) {
    const first = turns[0]?.start;
    if (!first || !isTree(first) || !(await this.init(workspace))) {
      return null;
    }

    const paths = new Set<string>();
    let now: string | null | undefined;
    for (const turn of turns) {
      if (!turn.start || !isTree(turn.start)) {
        continue;
      }

      let end = turn.end;
      if (!end) {
        now ??= await this.trackNow(workspace);
        end = now;
      }

      if (!end) {
        continue;
      }

      const diff = await this.diffNow(workspace, turn.start, end, Infinity);
      for (const file of diff.files) {
        paths.add(file.path);
      }
    }

    if (!paths.size) {
      return { files: [] as FileDelta[], target: [] as [string, Entry][] };
    }

    now ??= await this.trackNow(workspace);
    const current = now;
    if (!current) {
      return null;
    }

    // From the folder as it is now to how it was: only the files these turns touched.
    const back = await this.diffNow(workspace, current, first, Infinity);
    const files = back.files.filter((file) => paths.has(file.path));
    const target = await this.entries(
      workspace,
      first,
      files.map((file) => file.path)
    );

    return { files, target };
  }

  /** `track`, for use inside work that already holds the folder's queue. */
  private async trackNow(workspace: string): Promise<string | null> {
    try {
      await this.run(workspace, ['add', '-A', '--', '.']);
      const written = await this.run(workspace, ['write-tree']);
      const tree = written.toString('utf8').trim();

      return isTree(tree) ? tree : null;
    } catch {
      return null;
    }
  }

  private async entries(workspace: string, tree: string, paths: string[]): Promise<[string, Entry][]> {
    if (!paths.length) {
      return [];
    }

    const listed = await this.run(workspace, ['ls-tree', '-r', '-z', tree, '--', ...paths]);
    const out = listed.toString('utf8').split('\0').filter(Boolean);

    return out.map((line) => {
      const tab = line.indexOf('\t');
      const [mode, , sha] = line.slice(0, tab).split(' ');

      return [line.slice(tab + 1), { mode, sha }] as [string, Entry];
    });
  }

  private async diffNow(workspace: string, from: string, to: string, limit = MAX_LISTED): Promise<TurnDiff> {
    const nameStatus = await this.run(workspace, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to]);
    const names = nameStatus.toString('utf8').split('\0').filter(Boolean);
    const numstat = await this.run(workspace, ['diff-tree', '-r', '-z', '--no-renames', '--numstat', from, to]);
    const counts = numstat.toString('utf8').split('\0').filter(Boolean);
    const stat = new Map<string, [number | null, number | null]>();
    for (const countLine of counts) {
      const [added, deleted, ...rest] = countLine.split('\t');
      stat.set(rest.join('\t'), [added === '-' ? null : Number(added), deleted === '-' ? null : Number(deleted)]);
    }

    const all: FileDelta[] = [];
    for (let i = 0; i + 1 < names.length; i += 2) {
      const status = statusOf(names[i][0]);
      const path = names[i + 1];
      const [additions, deletions] = stat.get(path) ?? [null, null];
      all.push({ path, status, additions, deletions });
    }

    return {
      files: all.slice(0, limit),
      additions: all.reduce((total, file) => total + (file.additions ?? 0), 0),
      deletions: all.reduce((total, file) => total + (file.deletions ?? 0), 0),
      truncated: all.length > limit
    };
  }

  private repo(workspace: string) {
    return join(this.dir, createHash('sha1').update(resolve(workspace)).digest('hex').slice(0, 16));
  }

  private excludeFile(workspace: string) {
    return join(this.repo(workspace), 'info', 'exclude');
  }

  private init(workspace: string): Promise<boolean> {
    const key = resolve(workspace);
    let ready = this.ready.get(key);
    if (!ready) {
      ready = (async () => {
        try {
          if (!statSync(key).isDirectory()) {
            return false;
          }

          const repo = this.repo(key);
          if (!existsSync(join(repo, 'HEAD'))) {
            mkdirSync(repo, { recursive: true });
            await this.run(key, ['init', '--quiet']);
            await this.run(key, ['config', 'core.autocrlf', 'false']);
            await this.run(key, ['config', 'core.symlinks', 'true']);
            mkdirSync(join(repo, 'info'), { recursive: true });
            writeFileSync(this.excludeFile(key), `${IGNORED.join('\n')}\n`);
          }

          return true;
        } catch {
          return false;
        }
      })();
      this.ready.set(key, ready);
      void ready.then((ok) => ok || this.ready.delete(key));
    }

    return ready;
  }

  /** One job at a time per folder: they share an index. */
  private serial<Result>(workspace: string, job: () => Promise<Result>): Promise<Result> {
    const key = resolve(workspace);
    const run = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
    this.queues.set(key, run);

    return run;
  }

  private run(workspace: string, args: string[]): Promise<Buffer> {
    return new Promise((ok, fail) => {
      execFile(
        this.git,
        ['--literal-pathspecs', '-c', 'core.quotepath=off', ...args],
        {
          cwd: resolve(workspace),
          env: { ...process.env, GIT_DIR: this.repo(workspace), GIT_WORK_TREE: resolve(workspace), GIT_OPTIONAL_LOCKS: '0' },
          maxBuffer: 256 * 1024 * 1024,
          encoding: 'buffer'
        },
        (err, stdout) => (err ? fail(err) : ok(stdout))
      );
    });
  }
}

interface Entry {
  mode: string;
  sha: string;
}
