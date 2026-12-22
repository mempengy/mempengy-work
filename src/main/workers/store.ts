import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { WorkerInfo, WorkerStatus } from '../../shared/ipc';
import { gitRaw } from '../agent/tools/git-tools';
import { orm } from '../migrations';
import { threads, workers } from '../schema';
import { theme } from '../../themes/active';

export const MAX_RUNNING_WORKERS = 3;
const LIVE: WorkerStatus[] = ['running', 'done', 'failed', 'stopped', 'interrupted'];

export interface WorkerRow {
  threadId: string;
  parentThreadId: string;
  name: string;
  branch: string;
  path: string;
  baseCommit: string;
  status: WorkerStatus;
  summary: string;
  createdAt: number;
}

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'worker';

/**
 * Background workers: each is its own chat that works in a separate git worktree (a second checkout of the same repository on its
 * own branch, kept in the app's data folder, not in the user's folder), so several can edit at once without touching each other or the user.
 * The worker's changes come back by merging its branch, which the parent agent asks the user to approve.
 */
export class WorkerStore {
  private orm;
  constructor(
    db: DatabaseSync,
    private dataDir: string
  ) {
    this.orm = orm(db);
    // A worker that was running when the app closed has no run any more.
    this.orm.update(workers).set({ status: 'interrupted' }).where(eq(workers.status, 'running')).run();
  }

  get(threadId: string): WorkerRow | undefined {
    return this.orm.select().from(workers).where(eq(workers.threadId, threadId)).get() as WorkerRow | undefined;
  }

  /** Where a worker chat works, or null for any other chat (or a worker whose work is merged or thrown away). */
  pathOf(threadId: string): string | null {
    const worker = this.get(threadId);

    return worker && LIVE.includes(worker.status) && existsSync(worker.path) ? worker.path : null;
  }

  isWorker(threadId: string) {
    return !!this.get(threadId);
  }

  list(parentThreadId: string): WorkerRow[] {
    return this.orm.select().from(workers).where(eq(workers.parentThreadId, parentThreadId)).orderBy(desc(workers.createdAt)).all() as WorkerRow[];
  }

  // oxlint-disable-next-line id-denylist -- public method name used by other modules
  info(parentThreadId: string, isWaiting: (threadId: string) => boolean = () => false): WorkerInfo[] {
    return this.list(parentThreadId).map((worker) => ({
      threadId: worker.threadId,
      name: worker.name,
      branch: worker.branch,
      status: worker.status,
      summary: worker.summary,
      createdAt: worker.createdAt,
      waiting: worker.status === 'running' && isWaiting(worker.threadId)
    }));
  }

  byName(parentThreadId: string, name: string): WorkerRow | undefined {
    const wanted = name.trim().toLowerCase();

    return this.list(parentThreadId).find((worker) => worker.name.toLowerCase() === wanted || worker.branch === name || slugOf(worker.name) === slugOf(name));
  }

  running(parentThreadId: string) {
    return this.list(parentThreadId).filter((worker) => worker.status === 'running').length;
  }

  /**
   * Gives a new worktree the project's installed dependencies, so the worker can run tests. A copy-on-write clone of `node_modules`
   * (instant and free of disk on APFS), and only when git ignores it, so the copy can never end up in a commit. Not a link: a worker
   * must not be able to change the user's own dependencies. Returns whether it worked; a worker without them installs its own.
   */
  private async cloneDependencies(root: string, path: string): Promise<boolean> {
    const src = join(root, 'node_modules');
    if (process.platform !== 'darwin' || !existsSync(src) || existsSync(join(path, 'node_modules'))) {
      return false;
    }

    const ignored = await gitRaw(root, ['check-ignore', '-q', 'node_modules/']).then(
      () => true,
      () => false
    );
    if (!ignored) {
      return false;
    }

    return new Promise((resolve) => execFile('cp', ['-cR', src, join(path, 'node_modules')], { timeout: 120_000 }, (err) => resolve(!err)));
  }

  /** Makes the worktree and branch for a new worker. The caller creates the worker's chat and then calls `register`. */
  async createWorktree(root: string, name: string): Promise<{ branch: string; path: string; baseCommit: string; deps: boolean }> {
    const head = await gitRaw(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '');
    const baseCommit = head.trim();
    if (!baseCommit) {
      throw new Error('A worker needs a git repository with at least one commit.');
    }

    const id = randomUUID().slice(0, 6);
    const branch = `pengy/${slugOf(name)}-${id}`;
    const dir = join(this.dataDir, 'worktrees');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${slugOf(name)}-${id}`);
    await gitRaw(root, ['worktree', 'add', '-q', '-b', branch, path, baseCommit]);

    return { branch, path, baseCommit, deps: await this.cloneDependencies(root, path) };
  }

  register(row: Omit<WorkerRow, 'status' | 'summary' | 'createdAt'>) {
    const { threadId, parentThreadId, name, branch, path, baseCommit } = row;
    this.orm.transaction((tx) => {
      tx.insert(workers)
        .values({ threadId, parentThreadId, name, branch, path, baseCommit, status: 'running', summary: '', notified: false, createdAt: Date.now() })
        .run();
      tx.update(threads).set({ kind: 'worker' }).where(eq(threads.id, threadId)).run();
    });
  }

  setStatus(threadId: string, status: WorkerStatus, summary?: string) {
    this.orm
      .update(workers)
      .set(summary === undefined ? { status } : { status, summary })
      .where(eq(workers.threadId, threadId))
      .run();
  }

  /** Saves whatever the worker changed as a commit on its branch. Returns a note when that failed. */
  private async save(worker: WorkerRow, subject: string): Promise<string> {
    try {
      const status = existsSync(worker.path) ? await gitRaw(worker.path, ['status', '--porcelain']) : '';
      if (status.trim()) {
        await gitRaw(worker.path, ['add', '-A']);
        await gitRaw(worker.path, [
          '-c',
          `user.name=${theme.brand.shortName} worker`,
          '-c',
          'user.email=worker@mempengy.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-q',
          '--no-verify',
          '-m',
          `Worker ${worker.name}: ${subject.slice(0, 60) || 'changes'}`
        ]);
      }

      return '';
    } catch (e) {
      return `\n(Could not save the worker's changes as a commit: ${e instanceof Error ? e.message : String(e)})`;
    }
  }

  /**
   * The worker's run ended: save its work as a commit on its branch and record how it ended. Returns the row, or undefined for a chat
   * that is not a live worker. A worker the user talked to again ends again, and is saved again.
   */
  async finish(threadId: string, outcome: 'done' | 'failed' | 'stopped', summary: string): Promise<WorkerRow | undefined> {
    const worker = this.get(threadId);
    if (!worker || !LIVE.includes(worker.status)) {
      return undefined;
    }

    const text = summary.trim().slice(0, 1500);
    const note = text + (await this.save(worker, text.split('\n')[0]));
    // Tell the parent again only when this is the first end after a run, not a repeat of a finished one.
    const first = worker.status === 'running' || worker.status === 'interrupted';
    this.orm
      .update(workers)
      .set({ status: outcome, summary: note, ...(first ? { notified: false } : {}) })
      .where(eq(workers.threadId, threadId))
      .run();

    return this.get(threadId);
  }

  /** Workers that ended and the parent has not been told of. */
  finished(parentThreadId: string): WorkerRow[] {
    return this.orm
      .select()
      .from(workers)
      .where(and(eq(workers.parentThreadId, parentThreadId), eq(workers.notified, false), inArray(workers.status, ['done', 'failed', 'stopped'])))
      .all() as WorkerRow[];
  }

  /** The parent has been told these ended: each is said once. */
  markTold(threadIds: string[]) {
    if (threadIds.length) {
      this.orm.update(workers).set({ notified: true }).where(inArray(workers.threadId, threadIds)).run();
    }
  }

  /** What the worker changed, as git's own summary of base..branch. */
  async changes(worker: WorkerRow): Promise<string> {
    try {
      const out = await gitRaw(worker.path, ['diff', '--stat', '--no-color', `${worker.baseCommit}..${worker.branch}`]);

      return out.trim() || 'No changes.';
    } catch (e) {
      return `Could not read the changes: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** Brings the worker's branch into the checkout at `root`. A conflict is undone, so the user's folder is never left half merged. */
  async merge(root: string, worker: WorkerRow): Promise<{ ok: true; log: string } | { ok: false; reason: string }> {
    if (worker.status === 'running') {
      return { ok: false, reason: 'The worker is still running. Wait for it to finish, or discard it.' };
    }

    if (worker.status === 'merged' || worker.status === 'discarded') {
      return { ok: false, reason: `This worker is already ${worker.status}.` };
    }

    // The worker may have been talked to since its last save.
    await this.save(worker, 'last changes');
    try {
      await gitRaw(root, ['merge', '--no-ff', '--no-edit', '--no-verify', '-m', `Merge worker ${worker.name} (${worker.branch})`, worker.branch]);
    } catch (e) {
      const unmerged = await gitRaw(root, ['diff', '--name-only', '--diff-filter=U']).catch(() => '');
      const conflicted = unmerged.trim();
      await gitRaw(root, ['merge', '--abort']).catch(() => undefined);
      const why = e instanceof Error ? e.message : String(e);

      return {
        ok: false,
        reason: conflicted
          ? `Merging conflicts in: ${conflicted.split('\n').join(', ')}. Nothing was changed. Ask the user how to resolve it, or have another worker redo the task from the current code.`
          : `Git refused the merge: ${why.split('\n')[0]}`
      };
    }

    const latest = await gitRaw(root, ['log', '-1', '--format=%h %s']).catch(() => '');
    const log = latest.trim();
    await this.remove(root, worker, 'merged');

    return { ok: true, log };
  }

  /** Drops the worktree and its branch, and records why. */
  async remove(root: string, worker: WorkerRow, status: 'merged' | 'discarded') {
    await gitRaw(root, ['worktree', 'remove', '--force', worker.path]).catch(() => undefined);
    if (existsSync(worker.path)) {
      rmSync(worker.path, { recursive: true, force: true });
    }

    await gitRaw(root, ['worktree', 'prune']).catch(() => undefined);
    await gitRaw(root, ['branch', status === 'merged' ? '-d' : '-D', worker.branch]).catch(() => undefined);
    this.setStatus(worker.threadId, status);
  }
}
