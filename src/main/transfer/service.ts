import type { DataProgress, DataUsage, ImportPreview } from '../../shared/ipc';
import { exportFileName, threadToMarkdown } from '../../shared/export';
import { copy } from '../../themes/active';
import type { ArtifactStore } from '../artifacts';
import type { ThreadStore } from '../db';
import type { MemoryStore } from '../memory';
import type { AppPaths } from '../paths';
import { dataSizes, scheduleClear } from '../stored-data';
import { ExportCancelled, exportAll, type Progress } from './export';
import { applyImport, ImportCancelled, ImportError, previewImport } from './import';

const SEND_EVERY_MS = 250;

export interface DataTransferOptions {
  threads: ThreadStore;
  artifacts: ArtifactStore;
  memory: MemoryStore;
  paths: AppPaths;
  appVersion: string;
  /** Told where the export or import stands, a few times a second. */
  onProgress: (p: DataProgress) => void;
}

/** The size, export, import and clearing of everything stored. One export or import runs at a time. */
export class DataTransfer {
  private current: DataProgress | null = null;
  private abort: AbortController | null = null;
  private sentAt = 0;
  /** The file last looked at, which is the one `import` brings in. */
  private picked: string | null = null;

  constructor(private o: DataTransferOptions) {}

  usage(): DataUsage {
    return { ...dataSizes(this.o.paths), chats: this.o.threads.list().length };
  }

  status(): DataProgress | null {
    return this.current;
  }

  get busy(): boolean {
    return this.current?.stage === 'running' || this.current?.stage === 'finishing';
  }

  cancel(): void {
    this.abort?.abort();
  }

  async export(out: string): Promise<DataProgress> {
    const { threads, memory, paths, appVersion } = this.o;

    return this.run('export', async (signal, onProgress) => {
      threads.flushAll();
      const res = await exportAll({
        db: threads.db,
        dir: paths.history,
        workspaceRoot: paths.workspaces,
        appVersion,
        memory: memory.list(),
        out,
        signal,
        onProgress,
        readable: () => this.readable()
      });

      return { path: res.path, bytes: res.bytes, totalBytes: res.bytes };
    });
  }

  /** Says what a file would bring in, and remembers it for `import`. */
  async preview(path: string): Promise<ImportPreview> {
    this.assertIdle();
    this.picked = null;
    const preview = await previewImport(path, this.o.threads.db).catch((e) => {
      throw new Error(errorText(e));
    });
    this.picked = path;

    return preview;
  }

  /** The stores and the agent's saved state read the database once at start, so the app restarts after one that is `done`. */
  async import(): Promise<DataProgress> {
    if (this.busy) {
      return this.current!;
    }

    const path = this.picked;
    if (!path) {
      throw new Error(copy.system.data.chooseFirst);
    }

    const { threads, memory, paths } = this.o;

    return this.run('import', async (signal, onProgress) => {
      const r = await applyImport({ path, db: threads.db, dir: paths.history, workspaceRoot: paths.workspaces, memory, signal, onProgress });

      return { message: copy.system.data.imported(r.chats, r.skippedChats) };
    });
  }

  assertIdle(): void {
    if (this.busy) {
      throw new Error(copy.system.data.busy);
    }
  }

  /** Everything is deleted at the next start, when nothing has it open. */
  scheduleClear(): void {
    if (this.busy) {
      throw new Error(copy.system.data.waitExport);
    }

    scheduleClear(this.o.paths);
  }

  /** Copies for reading, beside the data the importer uses. */
  private *readable() {
    const used = new Set<string>();
    for (const t of this.o.threads.list()) {
      let name = `readable/chats/${exportFileName(t.title).replace(/\.md$/, '')}`;
      if (used.has(name)) {
        name += `-${t.id.slice(0, 8)}`;
      }

      used.add(name);
      yield { path: `${name}.md`, content: threadToMarkdown(t.title, this.o.threads.load(t.id)) };
    }

    for (const a of this.o.artifacts.allDocuments()) {
      yield { path: `readable/documents/${a.id}-${exportFileName(a.title)}`, content: a.markdown };
    }
  }

  private send(p: DataProgress) {
    this.current = p;
    this.sentAt = Date.now();
    this.o.onProgress(p);
  }

  private async run(
    op: DataProgress['op'],
    work: (signal: AbortSignal, onProgress: (p: Progress) => void) => Promise<Partial<DataProgress>>
  ): Promise<DataProgress> {
    if (this.busy) {
      return this.current!;
    }

    const abort = (this.abort = new AbortController());
    const tick = (p: Progress) => {
      const stage = p.finishing ? 'finishing' : 'running';
      if (stage === this.current?.stage && Date.now() - this.sentAt < SEND_EVERY_MS) {
        return;
      }

      this.send({ op, stage, phase: p.phase, done: p.done, total: p.total, bytes: p.bytes, totalBytes: p.totalBytes });
    };

    this.send({ op, stage: 'running', bytes: 0, totalBytes: 0 });
    try {
      const done = await work(abort.signal, tick);
      const total = this.current?.totalBytes ?? 0;
      this.send({ op, stage: 'done', bytes: total, totalBytes: total, ...done });
    } catch (e) {
      const cancelled = e instanceof ExportCancelled || e instanceof ImportCancelled;
      this.send({ op, stage: cancelled ? 'cancelled' : 'error', bytes: 0, totalBytes: 0, message: cancelled ? undefined : errorText(e) });
    }

    this.abort = null;

    return this.current!;
  }
}

function errorText(e: unknown): string {
  if (e instanceof ImportError) {
    return e.message;
  }

  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC') {
    return copy.system.data.diskFull;
  }

  if (code === 'EACCES' || code === 'EPERM') {
    return copy.system.data.cannotWrite;
  }

  return copy.system.data.wrong(e instanceof Error ? e.message : String(e));
}
