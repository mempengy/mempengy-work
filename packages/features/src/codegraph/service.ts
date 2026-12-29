import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { sep } from 'node:path';
import { loadFolderNaming, runWithFolderName } from './library-dir';

const IDLE_MS = 10 * 60_000;
const RETRY_AFTER_MS = 2 * 60_000;
/** How long closing waits for an index that was told to stop. */
const STOP_WAIT_MS = 5000;

/**
 * How long a question waits for an index that is still being built. Most projects index well within it, so the first question is
 * answered instead of turned away; a large one that takes minutes gets the progress and a way on, rather than holding up the chat.
 */
export const INDEX_WAIT_MS = 45_000;

/** The most characters of an answer passed on: one dense answer stays in the context window, so a broad question must not fill it. */
export const MAX_ANSWER_CHARS = 16_000;

/** The part of CodeGraph's library this app uses. The package's own types do not cover `ToolHandler`, which is why they are repeated here. */
export interface GraphLib {
  open(root: string, options?: { sync?: boolean; readOnly?: boolean }): Promise<GraphHandle>;
  init(root: string, options?: { index?: boolean }): Promise<GraphHandle>;
  isInitialized(root: string): boolean;
  /** Runs a tool of CodeGraph's MCP server against a project it opens or is given. */
  explore(cg: GraphHandle, query: string): Promise<{ text: string; isError: boolean }>;
}

export interface GraphHandle {
  indexAll(options?: { onProgress?: (progress: { phase: string; current: number; total: number }) => void; signal?: AbortSignal }): Promise<unknown>;
  watch(): void;
  unwatch(): void;
  close(): void;
}

/** A project opened by the real library: the handle it gave, behind methods that run with the user's folder name. */
type NamedHandle = GraphHandle & { graph: GraphHandle };

export type GraphStatus =
  { state: 'indexing'; phase: string; current: number; total: number } | { state: 'ready'; readOnly: boolean } | { state: 'failed'; error: string };

interface Entry {
  cg: GraphHandle | null;
  status: GraphStatus;
  readOnly: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  failedAt: number;
  ready: Promise<void>;
  /** Aborted when the entry is released: stops a build under way, and keeps its watcher from starting. */
  stopping: AbortController;
}

/** Where a platform package keeps its compiled library: inside an asar archive it cannot run, so electron-builder unpacks it next to it. */
const unpacked = (path: string) => path.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);

/** Loads CodeGraph's library from the platform package that npm installed beside it. Loaded on first use: it is large, and most chats never need it. */
export function loadGraphLib(dirName?: string): GraphLib {
  // CodeGraph reports anonymous usage unless told not to, and this app never sends any.
  process.env.CODEGRAPH_TELEMETRY = '0';
  process.env.DO_NOT_TRACK = '1';
  const folderName = dirName?.trim();
  const customName = folderName && folderName !== '.codegraph' ? folderName : '';
  const inFolder = <Result>(work: () => Result) => runWithFolderName(customName, work);

  const req = createRequire(import.meta.url);
  const base = `@colbymchenry/codegraph-${process.platform}-${process.arch}/lib/dist`;
  const path = (file: string) => {
    const found = req.resolve(`${base}/${file}`);

    return [unpacked(found), found].find((path) => existsSync(path)) ?? found;
  };

  loadFolderNaming(path('directory.js'));
  const CodeGraph = req(path('index.js')).default;
  // `ToolHandler` is not part of the package's public exports, so the version is pinned in package.json and a test calls it.
  const { ToolHandler } = req(path('mcp/tools.js'));
  // Each method of an opened project asks for its folder too, so each runs with this user's name.
  const named = (graph: GraphHandle): NamedHandle => ({
    graph,
    indexAll: (options) => inFolder(() => graph.indexAll(options)),
    watch: () => inFolder(() => graph.watch()),
    unwatch: () => inFolder(() => graph.unwatch()),
    close: () => inFolder(() => graph.close())
  });

  return {
    open: (root, options) => inFolder(async () => named(await CodeGraph.open(root, options))),
    init: (root, options) => inFolder(async () => named(await CodeGraph.init(root, options))),
    isInitialized: (root) => inFolder(() => CodeGraph.isInitialized(root)),
    explore: (handle, query) =>
      inFolder(async () => {
        const result = await new ToolHandler((handle as NamedHandle).graph).execute('codegraph_explore', { query });

        return { text: (result.content as { text?: string }[]).map((part) => part.text ?? '').join('\n'), isError: !!result.isError };
      })
  };
}

/**
 * The code graph of each project: built the first time it is asked for, kept current by CodeGraph's own file watcher while the
 * project is in use, and released when idle. The index is CodeGraph's usual `.codegraph/` folder in the project, which ignores itself in git.
 */
export class CodeGraphService {
  private entries = new Map<string, Entry>();
  private lib: GraphLib | null = null;
  private isDisposed = false;

  constructor(
    private load: () => GraphLib = loadGraphLib,
    private indexWaitMs = INDEX_WAIT_MS
  ) {}

  status(root: string): GraphStatus | null {
    return this.entries.get(root)?.status ?? null;
  }

  /** Whether an index is being built, which closing would throw away. */
  isBusy(): boolean {
    return [...this.entries.values()].some((entry) => entry.status.state === 'indexing');
  }

  /** Answers a question about the project from its graph, starting the index when there is none yet and waiting a while for it. */
  async explore(root: string, query: string): Promise<string> {
    if (this.isDisposed) {
      return 'CodeGraph is not available here: it has closed. Use search, ast_search and symbols instead.';
    }

    const e = this.entry(root);
    this.touch(root, e);
    if (e.status.state === 'indexing') {
      await this.waitForIndex(e);
    }

    if (e.status.state === 'failed') {
      return `CodeGraph is not available here: ${e.status.error}. Use search, ast_search and symbols instead.`;
    }

    if (e.status.state === 'indexing') {
      const status = e.status;

      return `CodeGraph is still building the index for this project (${status.phase} ${status.current}/${status.total}): a large project takes a few minutes. Use search, ast_search and symbols for now and try again shortly.`;
    }

    const result = await this.lib!.explore(e.cg!, query);
    const text =
      result.text.length > MAX_ANSWER_CHARS
        ? `${result.text.slice(0, MAX_ANSWER_CHARS)}\n\n[Answer cut at ${MAX_ANSWER_CHARS} characters: ask about a narrower area or name a symbol.]`
        : result.text;

    return e.readOnly ? `${text}\n\n[Read-only index: another process is updating it, so very recent edits may be missing.]` : text;
  }

  /** Until the index is built or fails, or `indexWaitMs` has passed, whichever comes first. */
  private async waitForIndex(e: Entry): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.indexWaitMs);
    });
    try {
      await Promise.race([e.ready, timeUp]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Deletes nothing: stops every build and closes every watcher and database. A later question opens them again. */
  async releaseAll(): Promise<void> {
    const released = [...this.entries].map(([root, e]) => this.release(root, e));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_WAIT_MS);
    });
    await Promise.race([Promise.all(released), timeUp]);
    clearTimeout(timer);
  }

  /** `releaseAll` for good: nothing opens again. */
  dispose(): Promise<void> {
    this.isDisposed = true;

    return this.releaseAll();
  }

  private entry(root: string): Entry {
    const have = this.entries.get(root);
    if (have && (have.status.state !== 'failed' || Date.now() - have.failedAt < RETRY_AFTER_MS)) {
      return have;
    }

    const e: Entry = {
      cg: null,
      status: { state: 'indexing', phase: 'starting', current: 0, total: 0 },
      readOnly: false,
      timer: null,
      failedAt: 0,
      ready: Promise.resolve(),
      stopping: new AbortController()
    };
    this.entries.set(root, e);
    e.ready = this.start(root, e).catch((err) => {
      e.status = { state: 'failed', error: err instanceof Error ? err.message : String(err) };
      e.failedAt = Date.now();
    });

    return e;
  }

  private async start(root: string, e: Entry): Promise<void> {
    this.lib ??= this.load();
    const lib = this.lib;
    if (lib.isInitialized(root)) {
      try {
        e.cg = await lib.open(root, { sync: true });
      } catch {
        // Another process (the codegraph CLI, say) holds the writer lock: read what it has built.
        e.cg = await lib.open(root, { readOnly: true });
        e.readOnly = true;
      }

      e.status = { state: 'ready', readOnly: e.readOnly };
    } else {
      e.cg = await lib.init(root, { index: false });
      await e.cg.indexAll({
        signal: e.stopping.signal,
        onProgress: (progress) => {
          e.status = { state: 'indexing', phase: progress.phase, current: progress.current, total: progress.total };
        }
      });
      e.status = { state: 'ready', readOnly: false };
    }

    if (!e.readOnly && !e.stopping.signal.aborted) {
      e.cg.watch();
    }
  }

  private touch(root: string, e: Entry): void {
    if (e.timer) {
      clearTimeout(e.timer);
    }

    e.timer = setTimeout(() => this.release(root, e), IDLE_MS);
    e.timer.unref?.();
  }

  private release(root: string, e: Entry): Promise<void> {
    if (e.timer) {
      clearTimeout(e.timer);
    }

    this.entries.delete(root);
    e.stopping.abort();

    return e.ready.then(() => {
      try {
        e.cg?.unwatch();
        e.cg?.close();
      } catch {
        // already closed
      }
    });
  }
}
