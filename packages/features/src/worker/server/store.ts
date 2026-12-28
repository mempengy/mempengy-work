import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type FeatureDb, gitRaw } from '@mempengy/feature-api/main';
import { type ContentHit, HIT_END, HIT_START, theme } from '@mempengy/shared/feature-api/shared';
import type { WorkerInfo, WorkerStatus } from '@mempengy/shared/features/worker/common/types';

interface WorkersTable {
  thread_id: string;
  parent_thread_id: string;
  name: string;
  branch: string;
  path: string;
  base_commit: string;
  status: WorkerStatus;
  summary: string;
  notified: number;
  created_at: number;
}

export interface WorkerDatabase {
  workers: WorkersTable;
}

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

/** The text around the first word found in it, with that word between the search markers. */
function markedSnippet(text: string, words: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0), text.length);
  const word = words.find((candidate) => lower.indexOf(candidate) === at) ?? '';
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + word.length + 80);

  return `${start > 0 ? '…' : ''}${text.slice(start, at)}${word ? HIT_START + text.slice(at, at + word.length) + HIT_END : ''}${text.slice(at + word.length, end)}${end < text.length ? '…' : ''}`;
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
  private readonly db;
  private readonly cache = new Map<string, WorkerRow & { notified: number }>();
  private writeQueue: Promise<unknown> = Promise.resolve();
  private readonly readyPromise: Promise<void>;
  private pendingWrites = 0;
  private isClosed = false;
  /** Workers found running under another server when this was opened: they are that server's, not this one's to wait for. */
  private readonly elsewhere = new Set<string>();

  constructor(
    database: FeatureDb<WorkerDatabase>,
    private dataDir: string,
    /** Whether another live process is running a chat. Nothing is, unless the host can say otherwise. */
    isRunningElsewhere: (threadId: string) => Promise<boolean> = async () => false
  ) {
    this.db = database.kysely;
    // Load existing rows and mark as 'interrupted' those left 'running' that no live process runs any more.
    this.readyPromise = this.enqueue(async () => {
      await this.interruptAbandoned(isRunningElsewhere);
      const rows = await this.db.selectFrom('workers').selectAll().execute();
      this.cache.clear();
      for (const row of rows) {
        const parsed = this.read(row);
        if (parsed) {
          this.cache.set(parsed.threadId, { ...parsed, notified: Number(row.notified) });
        }
      }
    });
    // A setup that fails before anything awaits this must not leave an unhandled rejection behind.
    this.readyPromise.catch(() => undefined);
  }

  private async interruptAbandoned(isRunningElsewhere: (threadId: string) => Promise<boolean>) {
    const running = await this.db.selectFrom('workers').select('thread_id').where('status', '=', 'running').execute();
    const abandoned: string[] = [];
    for (const { thread_id: threadId } of running) {
      // Unknown counts as running: a live worker must not be interrupted.
      if (await isRunningElsewhere(threadId).catch(() => true)) {
        this.elsewhere.add(threadId);
      } else {
        abandoned.push(threadId);
      }
    }

    if (abandoned.length) {
      await this.db.updateTable('workers').set({ status: 'interrupted' }).where('thread_id', 'in', abandoned).where('status', '=', 'running').execute();
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    if (this.isClosed) {
      return Promise.resolve(undefined as T);
    }

    this.pendingWrites += 1;
    const next = this.writeQueue.then(work, work);
    const settled = () => {
      this.pendingWrites -= 1;
    };

    this.writeQueue = next.then(settled, settled);

    return next;
  }

  /** Whether a worker of this process is running or a write has not reached the database yet. */
  isBusy(): boolean {
    return this.pendingWrites > 0 || [...this.cache.values()].some((worker) => worker.status === 'running' && !this.elsewhere.has(worker.threadId));
  }

  /** Writes out what waits and takes no more: the user's container is closing. */
  async close() {
    this.isClosed = true;
    await this.writeQueue;
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  get(threadId: string): WorkerRow | undefined {
    const row = this.cache.get(threadId);
    if (!row) {
      return undefined;
    }

    const { notified: _notified, ...worker } = row;

    return worker;
  }

  allThreadIds(): string[] {
    return [...this.cache.keys()];
  }

  private read(row: unknown): WorkerRow | undefined {
    if (!row) {
      return undefined;
    }

    const found = row as Record<string, string | number>;

    return {
      threadId: String(found.thread_id),
      parentThreadId: String(found.parent_thread_id),
      name: String(found.name),
      branch: String(found.branch),
      path: String(found.path),
      baseCommit: String(found.base_commit),
      status: String(found.status) as WorkerStatus,
      summary: String(found.summary),
      createdAt: Number(found.created_at)
    };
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
    return [...this.cache.values()]
      .filter((worker) => worker.parentThreadId === parentThreadId)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(({ notified: _notified, ...worker }) => worker);
  }

  /** Workers whose name or report holds the words typed, newest first, as hits with the match marked. */
  search(query: string, limit: number): ContentHit[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      return [];
    }

    const rows = [...this.cache.values()]
      .filter((worker) => {
        const lowerName = worker.name.toLowerCase();
        const lowerSummary = worker.summary.toLowerCase();

        return words.every((word) => lowerName.includes(word) || lowerSummary.includes(word));
      })
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, limit);

    return rows.map((worker) => ({ threadId: worker.threadId, snippet: markedSnippet(`${worker.name}: ${worker.summary}`.trim(), words) }));
  }

  /** The workers of a chat as the window shows them. */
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

  async register(row: Omit<WorkerRow, 'status' | 'summary' | 'createdAt'>) {
    const { threadId, parentThreadId, name, branch, path, baseCommit } = row;
    const createdAt = Date.now();
    this.cache.set(threadId, { threadId, parentThreadId, name, branch, path, baseCommit, status: 'running', summary: '', createdAt, notified: 0 });
    await this.enqueue(() =>
      this.db
        .insertInto('workers')
        .values({
          thread_id: threadId,
          parent_thread_id: parentThreadId,
          name,
          branch,
          path,
          base_commit: baseCommit,
          status: 'running',
          summary: '',
          notified: 0,
          created_at: createdAt
        })
        .execute()
    );
  }

  async setStatus(threadId: string, status: WorkerStatus, summary?: string) {
    this.elsewhere.delete(threadId);
    const existing = this.cache.get(threadId);
    if (existing) {
      this.cache.set(threadId, { ...existing, status, ...(summary !== undefined ? { summary } : {}) });
    }

    await this.enqueue(() => {
      const patch: Partial<WorkersTable> = summary === undefined ? { status } : { status, summary };

      return this.db.updateTable('workers').set(patch).where('thread_id', '=', threadId).execute();
    });
  }

  /** Removes what the feature kept for a chat that was deleted. */
  async forget(threadId: string) {
    for (const [id, worker] of [...this.cache.entries()]) {
      if (id === threadId || worker.parentThreadId === threadId) {
        this.cache.delete(id);
      }
    }

    await this.enqueue(() =>
      this.db
        .deleteFrom('workers')
        .where((eb) => eb.or([eb('thread_id', '=', threadId), eb('parent_thread_id', '=', threadId)]))
        .execute()
    );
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

    this.elsewhere.delete(threadId);
    const text = summary.trim().slice(0, 1500);
    const note = text + (await this.save(worker, text.split('\n')[0]));
    // Tell the parent again only when this is the first end after a run, not a repeat of a finished one.
    const first = worker.status === 'running' || worker.status === 'interrupted';
    const existing = this.cache.get(threadId);
    if (existing) {
      this.cache.set(threadId, { ...existing, status: outcome, summary: note, notified: first ? 0 : existing.notified });
    }

    await this.enqueue(() =>
      this.db
        .updateTable('workers')
        .set({ status: outcome, summary: note, ...(first ? { notified: 0 } : {}) })
        .where('thread_id', '=', threadId)
        .execute()
    );

    return this.get(threadId);
  }

  /** Workers that ended and the parent has not been told of. */
  finished(parentThreadId: string): WorkerRow[] {
    return [...this.cache.values()]
      .filter((worker) => worker.parentThreadId === parentThreadId && worker.notified === 0 && ['done', 'failed', 'stopped'].includes(worker.status))
      .map(({ notified: _notified, ...worker }) => worker);
  }

  /** The parent has been told these ended: each is said once. */
  async markTold(threadIds: string[]) {
    for (const threadId of threadIds) {
      const existing = this.cache.get(threadId);
      if (existing) {
        this.cache.set(threadId, { ...existing, notified: 1 });
      }
    }

    if (threadIds.length === 0) {
      return;
    }

    await this.enqueue(() => this.db.updateTable('workers').set({ notified: 1 }).where('thread_id', 'in', threadIds).execute());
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
    await this.setStatus(worker.threadId, status);
  }
}
