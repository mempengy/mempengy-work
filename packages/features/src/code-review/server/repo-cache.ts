import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitExec, type GitCommandEnv } from '@mempengy/feature-api/main';
import { assertSafeRef } from './git-provider';

const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_REPOS = 10;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const META_FILE = 'meta.json';

interface RepoCacheEntry {
  repoKey: string;
  hash: string;
  lastUsedAt: number;
  approxBytes: number;
}

interface RepoCacheMeta {
  entries: Record<string, RepoCacheEntry>;
}

export interface SnapshotRequest {
  repoKey: string;
  cloneUrl: string;
  headSha: string;
  fallbackRef?: string;
  /** Supplies the proxy/egress environment for `git fetch`, released when the fetch finishes. */
  gitEnv?: () => Promise<GitCommandEnv>;
  signal?: AbortSignal;
}

export interface SnapshotResult {
  bareRepoPath: string;
  commitSha: string;
}

export interface RepoCacheOptions {
  ttlMs?: number;
  maxRepos?: number;
  maxBytes?: number;
  fetchTimeoutMs?: number;
}

function hashRepoKey(repoKey: string): string {
  return createHash('sha256').update(repoKey).digest('hex').slice(0, 24);
}

async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) {
        total += info.size;
      }
    }
  }

  return total;
}

async function hasCommit(bareRepoPath: string, sha: string): Promise<boolean> {
  try {
    const result = await gitExec(bareRepoPath, ['cat-file', '-e', `${sha}^{commit}`], { acceptExitCodes: [0, 1, 128] });

    return result.code === 0;
  } catch {
    return false;
  }
}

export class RepoCacheManager {
  private readonly rootDir: string;
  private readonly ttlMs: number;
  private readonly maxRepos: number;
  private readonly maxBytes: number;
  private readonly fetchTimeoutMs: number;
  private readonly inflight = new Map<string, Promise<SnapshotResult>>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly refCounts = new Map<string, number>();
  private pruning: Promise<void> | null = null;
  private pruneRequested = false;
  private readonly metaWrites = new Set<Promise<void>>();
  private isDisposed = false;

  constructor(cacheDir: string, options: RepoCacheOptions = {}) {
    this.rootDir = join(cacheDir, 'repos');
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxRepos = options.maxRepos ?? DEFAULT_MAX_REPOS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  }

  bareRepoPathFor(repoKey: string): string {
    return join(this.rootDir, `${hashRepoKey(repoKey)}.git`);
  }

  async hasSnapshotCommit(repoKey: string, headSha: string): Promise<string | null> {
    const safeSha = assertSafeRef(headSha);
    const bareRepoPath = this.bareRepoPathFor(repoKey);
    if (!existsSync(bareRepoPath)) {
      return null;
    }

    return (await hasCommit(bareRepoPath, safeSha)) ? bareRepoPath : null;
  }

  async withReader<T>(bareRepoPath: string, fn: () => Promise<T>): Promise<T> {
    const count = this.refCounts.get(bareRepoPath) ?? 0;
    this.refCounts.set(bareRepoPath, count + 1);
    try {
      return await fn();
    } finally {
      const next = (this.refCounts.get(bareRepoPath) ?? 1) - 1;
      if (next <= 0) {
        this.refCounts.delete(bareRepoPath);
      } else {
        this.refCounts.set(bareRepoPath, next);
      }
    }
  }

  async ensureSnapshot(request: SnapshotRequest): Promise<SnapshotResult> {
    if (this.isDisposed) {
      throw new Error('Cancelled');
    }

    const safeSha = assertSafeRef(request.headSha);
    const hash = hashRepoKey(request.repoKey);
    const bareRepoPath = join(this.rootDir, `${hash}.git`);
    const flightKey = `${hash}:${safeSha}`;

    if (existsSync(bareRepoPath) && (await hasCommit(bareRepoPath, safeSha))) {
      const write = this.touchEntry(request.repoKey, hash, bareRepoPath);
      this.metaWrites.add(write);
      void write.finally(() => this.metaWrites.delete(write));

      return { bareRepoPath, commitSha: safeSha };
    }

    let pending = this.inflight.get(flightKey);
    if (!pending) {
      const controller = new AbortController();
      this.activeControllers.set(flightKey, controller);
      pending = this.syncBareRepo(hash, bareRepoPath, { ...request, headSha: safeSha }, controller.signal).finally(() => {
        this.inflight.delete(flightKey);
        this.activeControllers.delete(flightKey);
      });
      this.inflight.set(flightKey, pending);
    }

    if (!request.signal) {
      return pending;
    }

    return this.raceAbort(pending, request.signal);
  }

  /** Stops every fetch, and waits for them, for the pruning and for the metadata to be written. Nothing is fetched afterwards. */
  async dispose(): Promise<void> {
    this.isDisposed = true;
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }

    this.activeControllers.clear();
    await Promise.allSettled([...this.inflight.values(), ...this.metaWrites]);
    await this.pruning;
  }

  private async raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      throw new Error('Cancelled');
    }

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new Error('Cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  }

  private async syncBareRepo(hash: string, bareRepoPath: string, request: SnapshotRequest, signal: AbortSignal): Promise<SnapshotResult> {
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 });

    if (!existsSync(join(bareRepoPath, 'HEAD'))) {
      await mkdir(bareRepoPath, { recursive: true, mode: 0o700 });
      await gitExec(bareRepoPath, ['init', '--bare', '--quiet'], { signal, timeoutMs: 10_000 });
    }

    if (await hasCommit(bareRepoPath, request.headSha)) {
      await this.touchEntry(request.repoKey, hash, bareRepoPath);

      return { bareRepoPath, commitSha: request.headSha };
    }

    const leasedEnv = request.gitEnv ? await request.gitEnv() : undefined;
    try {
      const env = leasedEnv && Object.keys(leasedEnv.env).length > 0 ? leasedEnv.env : undefined;
      const fetchOpts = { env, signal, timeoutMs: this.fetchTimeoutMs, acceptExitCodes: [0] as const };
      const fetchBase = ['-c', 'protocol.ext.allow=never', 'fetch'];

      // 1. Try direct shallow fetch by commit SHA.
      let fetched = false;
      try {
        await gitExec(bareRepoPath, [...fetchBase, '--depth=1', '--no-tags', '--quiet', request.cloneUrl, request.headSha], fetchOpts);
        fetched = await hasCommit(bareRepoPath, request.headSha);
      } catch {
        fetched = false;
      }

      // 2. Fallback to change-request head ref (e.g. hosts rejecting direct-SHA fetch).
      if (!fetched && request.fallbackRef) {
        const safeFallback = assertSafeRef(request.fallbackRef);
        try {
          await gitExec(bareRepoPath, [...fetchBase, '--depth=1', '--no-tags', '--quiet', request.cloneUrl, safeFallback], fetchOpts);
          fetched = await hasCommit(bareRepoPath, request.headSha);
        } catch {
          fetched = false;
        }

        // If a commit was pushed in between loading the diff and fetching, grab a few more commits to locate headSha.
        if (!fetched) {
          try {
            await gitExec(bareRepoPath, [...fetchBase, '--depth=5', '--no-tags', '--quiet', request.cloneUrl, safeFallback], fetchOpts);
            fetched = await hasCommit(bareRepoPath, request.headSha);
          } catch {
            fetched = false;
          }
        }
      }

      if (!fetched) {
        throw new Error(`Could not fetch commit ${request.headSha.slice(0, 12)} into bare repo cache.`);
      }
    } finally {
      leasedEnv?.release();
    }

    await this.touchEntry(request.repoKey, hash, bareRepoPath);
    void this.pruneAsync();

    return { bareRepoPath, commitSha: request.headSha };
  }

  private async readMeta(): Promise<RepoCacheMeta> {
    const metaPath = join(this.rootDir, META_FILE);
    try {
      const raw = await readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<RepoCacheMeta>;
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) {
        return { entries: parsed.entries };
      }
    } catch {
      // Fresh cache metadata
    }

    return { entries: {} };
  }

  private async writeMeta(meta: RepoCacheMeta): Promise<void> {
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    await writeFile(join(this.rootDir, META_FILE), JSON.stringify(meta, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  private async touchEntry(repoKey: string, hash: string, bareRepoPath: string): Promise<void> {
    try {
      const meta = await this.readMeta();
      const approxBytes = await dirSizeBytes(bareRepoPath);
      meta.entries[hash] = { repoKey, hash, lastUsedAt: Date.now(), approxBytes };
      await this.writeMeta(meta);
    } catch {
      // Best-effort metadata update
    }
  }

  async pruneAsync(): Promise<void> {
    if (this.pruning) {
      this.pruneRequested = true;

      return this.pruning;
    }

    this.pruning = (async () => {
      do {
        this.pruneRequested = false;
        await this.runPrunePass();
      } while (this.pruneRequested);
    })().finally(() => {
      this.pruning = null;
    });

    return this.pruning;
  }

  private async runPrunePass(): Promise<void> {
    try {
      const meta = await this.readMeta();
      const now = Date.now();
      const entries = Object.values(meta.entries).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      const keep = new Map<string, RepoCacheEntry>();
      let totalBytes = 0;

      for (const entry of entries) {
        const dirPath = join(this.rootDir, `${entry.hash}.git`);
        if (!existsSync(dirPath)) {
          continue;
        }

        const isExpired = now - entry.lastUsedAt > this.ttlMs;
        if (isExpired && !this.isBusy(dirPath)) {
          await rm(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          continue;
        }

        keep.set(entry.hash, entry);
        totalBytes += entry.approxBytes;
      }

      const sortedKept = [...keep.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      for (const entry of sortedKept) {
        if (keep.size <= this.maxRepos && totalBytes <= this.maxBytes) {
          break;
        }

        const dirPath = join(this.rootDir, `${entry.hash}.git`);
        if (this.isBusy(dirPath)) {
          continue;
        }

        await rm(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        keep.delete(entry.hash);
        totalBytes -= entry.approxBytes;
      }

      await this.writeMeta({ entries: Object.fromEntries(keep) });
    } catch {
      // Never crash on cache maintenance
    }
  }

  private isBusy(bareRepoPath: string): boolean {
    if ((this.refCounts.get(bareRepoPath) ?? 0) > 0) {
      return true;
    }

    for (const key of this.inflight.keys()) {
      if (bareRepoPath.endsWith(`${key.split(':')[0]}.git`)) {
        return true;
      }
    }

    return false;
  }
}
