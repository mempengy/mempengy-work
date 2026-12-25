import {
  blameLocalFile,
  findFilesInRepo,
  hasLocalCommit,
  readLocalFileLines,
  readLocalFileRange,
  searchLocalRepo,
  splitFileLines
} from './git-provider';

const MAX_REMOTE_FILE_CACHE = 100;

export interface CodeLookup {
  readFileRange(path: string, startLine: number, endLine: number): Promise<string>;
  readFileLines(path: string): Promise<string[] | null>;
  searchCode(query: string, glob?: string): Promise<string>;
  findFiles(pattern: string): Promise<string>;
  blameFile(path: string, startLine: number, endLine: number): Promise<string>;
  /** Waits for any background repo snapshot sync to finish (or degrade to fallback). */
  ensureReady?(): Promise<void>;
  /** True when local git reads are immediately available without network sync. */
  isReady?(): boolean;
}

function sliceLines(content: string, startLine: number, endLine: number): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const from = Math.max(1, startLine);
  const to = Math.min(lines.length, Math.max(from, endLine));

  return lines
    .slice(from - 1, to)
    .map((line, index) => `${String(from + index).padStart(4)} | ${line}`)
    .join('\n');
}

function normalizeTreePath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Lookup backed directly by a local git repository (used for Local Git diffs). */
export function createLocalCodeLookup(repoPath: string, headRef: string): CodeLookup {
  return {
    readFileRange: (filePath, startLine, endLine) => readLocalFileRange(repoPath, normalizeTreePath(filePath), startLine, endLine, headRef),
    readFileLines: (filePath) => readLocalFileLines(repoPath, normalizeTreePath(filePath), headRef),
    searchCode: (query, glob) => searchLocalRepo(repoPath, query, glob, headRef),
    findFiles: (pattern) => findFilesInRepo(repoPath, pattern, headRef),
    blameFile: (filePath, startLine, endLine) => blameLocalFile(repoPath, normalizeTreePath(filePath), startLine, endLine, headRef),
    isReady: () => true
  };
}

export interface HybridCodeLookupOptions {
  /** Verified local repo path whose origin remote matches the PR/MR. */
  localRepoPath?: string | null;
  /** Exact commit SHA displayed on screen. */
  headSha: string;
  /** Background promise/factory returning the managed bare repo path containing `headSha`, or null on failure. */
  ensureBareRepo: () => Promise<string | null>;
  /** Synchronously returns the bare repo path if it is already warmed up. */
  getReadyBareRepo: () => string | null;
  /** Wraps bare repo reads in a refcount so eviction never deletes active packfiles. */
  withRepoReader: <T>(bareRepoPath: string, fn: () => Promise<T>) => Promise<T>;
  /** Provider REST file fetch fallback while bare cache is warming up or if git fetch fails. */
  fetchRemoteFile?: (filePath: string) => Promise<string>;
  /** Provider blame API fallback when backed by a shallow bare cache. */
  blameRemoteFile?: (filePath: string, startLine: number, endLine: number) => Promise<string>;
}

/**
 * Unified lookup for remote PR/MR reviews:
 * 1. Verified local repo fast-path when `headSha` exists locally.
 * 2. Managed shallow bare git cache at exact `headSha` (100% parity with local `git grep` / `git show` / `git ls-tree`).
 * 3. Instant remote REST file fetch while warming up, and normalized provider blame for shallow caches.
 */
export function createHybridCodeLookup(options: HybridCodeLookupOptions): CodeLookup {
  const { localRepoPath, headSha, ensureBareRepo, getReadyBareRepo, withRepoReader, fetchRemoteFile, blameRemoteFile } = options;

  let localHasShaPromise: Promise<boolean> | null = null;
  let localHasShaResolved: boolean | null = null;
  const remoteFileCache = new Map<string, string>();
  const remoteFileInflight = new Map<string, Promise<string>>();

  const checkLocalHasSha = (): Promise<boolean> => {
    if (!localRepoPath) {
      localHasShaResolved = false;

      return Promise.resolve(false);
    }

    if (!localHasShaPromise) {
      localHasShaPromise = hasLocalCommit(localRepoPath, headSha)
        .then((exists) => {
          localHasShaResolved = exists;

          return exists;
        })
        .catch(() => {
          localHasShaResolved = false;

          return false;
        });
    }

    return localHasShaPromise;
  };

  const fetchRemoteCached = async (filePath: string): Promise<string> => {
    if (!fetchRemoteFile) {
      return '';
    }

    const key = normalizeTreePath(filePath);
    const cached = remoteFileCache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    let inflight = remoteFileInflight.get(key);
    if (!inflight) {
      inflight = fetchRemoteFile(key)
        .then((content) => {
          if (remoteFileCache.size >= MAX_REMOTE_FILE_CACHE) {
            const oldest = remoteFileCache.keys().next().value;
            if (oldest !== undefined) {
              remoteFileCache.delete(oldest);
            }
          }

          remoteFileCache.set(key, content);

          return content;
        })
        .finally(() => {
          remoteFileInflight.delete(key);
        });
      remoteFileInflight.set(key, inflight);
    }

    return inflight;
  };

  const resolveGitRepo = async (): Promise<{ path: string; isLocalFull: boolean } | null> => {
    if (await checkLocalHasSha()) {
      return { path: localRepoPath!, isLocalFull: true };
    }

    const bare = await ensureBareRepo();

    return bare ? { path: bare, isLocalFull: false } : null;
  };

  return {
    isReady: () => localHasShaResolved === true || getReadyBareRepo() !== null,

    ensureReady: async () => {
      await resolveGitRepo();
    },

    readFileRange: async (filePath, startLine, endLine) => {
      const normalized = normalizeTreePath(filePath);
      const repo = await resolveGitRepo();
      if (repo) {
        const run = () => readLocalFileRange(repo.path, normalized, startLine, endLine, headSha);

        return repo.isLocalFull ? run() : withRepoReader(repo.path, run);
      }

      if (fetchRemoteFile) {
        const content = await fetchRemoteCached(normalized);

        return content ? sliceLines(content, startLine, endLine) : '(file not found)';
      }

      return '(file contents unavailable)';
    },

    readFileLines: async (filePath) => {
      const normalized = normalizeTreePath(filePath);

      // Never block UI line expansion on a network `git fetch`.
      if (await checkLocalHasSha()) {
        return readLocalFileLines(localRepoPath!, normalized, headSha);
      }

      const readyBare = getReadyBareRepo();
      if (readyBare) {
        return withRepoReader(readyBare, () => readLocalFileLines(readyBare, normalized, headSha));
      }

      if (fetchRemoteFile) {
        const content = await fetchRemoteCached(normalized);

        return content ? splitFileLines(content) : null;
      }

      return null;
    },

    searchCode: async (query, glob) => {
      const repo = await resolveGitRepo();
      if (!repo) {
        return '(repository search unavailable: could not sync repository snapshot)';
      }

      const run = () => searchLocalRepo(repo.path, query, glob, headSha);

      return repo.isLocalFull ? run() : withRepoReader(repo.path, run);
    },

    findFiles: async (pattern) => {
      const repo = await resolveGitRepo();
      if (!repo) {
        return '(file listing unavailable: could not sync repository snapshot)';
      }

      const run = () => findFilesInRepo(repo.path, pattern, headSha);

      return repo.isLocalFull ? run() : withRepoReader(repo.path, run);
    },

    blameFile: async (filePath, startLine, endLine) => {
      const normalized = normalizeTreePath(filePath);
      if (await checkLocalHasSha()) {
        return blameLocalFile(localRepoPath!, normalized, startLine, endLine, headSha);
      }

      if (blameRemoteFile) {
        return blameRemoteFile(normalized, startLine, endLine);
      }

      return '(blame unavailable)';
    }
  };
}
