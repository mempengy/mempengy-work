import type { ImportShift } from './shift';
import type { StorageUsage } from '@mempengy/shared/storage-limits';
import type { AppDb } from '../domains';
import type { DataProgress, DataUsage, ImportPreview } from '@mempengy/shared/ipc';
import { exportFileName, threadToMarkdown } from '@mempengy/shared/export';
import { copy } from '@mempengy/themes/active';
import type { ArtifactStore } from '../artifacts';
import type { ThreadStore } from '../threads';
import type { AppPaths } from '../paths';
import { scheduleClear, scheduleReset, storageSizes } from '../stored-data';
import type { BlobStore } from '../storage';
import type { TranscriptStore } from '../transcript-store';
import { ExportCancelled, exportAll, type Progress } from './export';
import { applyImport, ImportCancelled, ImportError, previewImport } from './import';

const SEND_EVERY_MS = 250;

export interface DataTransferOptions {
  db: AppDb;
  estimateDatabaseBytes?: () => number | Promise<number>;
  blobs?: BlobStore;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  artifacts: ArtifactStore;
  paths: AppPaths;
  appVersion: string;
  /** What features keep in databases of their own: given to an export, and taken back from an import. */
  features: {
    exportData: () => Record<string, unknown> | Promise<Record<string, unknown>>;
    importData: (id: string, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) => void | Promise<void>;
  };
  /** What the current user has stored and may store, when the server limits it. */
  storageUsage?: () => Promise<StorageUsage | undefined>;
  /** Told where the export or import stands, a few times a second. */
  onProgress: (progress: DataProgress) => void;
}

/** The size, export, import and clearing of everything stored. One export or import runs at a time. */
export class DataTransfer {
  private current: DataProgress | null = null;
  private abort: AbortController | null = null;
  private sentAt = 0;
  /** The file last looked at, which is the one `import` brings in. */
  private picked: string | null = null;

  constructor(private options: DataTransferOptions) {}

  async usage(): Promise<DataUsage> {
    const sizes = await storageSizes(this.options.paths, {
      estimateDatabaseBytes: this.options.estimateDatabaseBytes,
      blobs: this.options.blobs
    });

    const storage = await this.options.storageUsage?.();

    return { ...sizes, chats: (await this.options.threads.list()).length, ...(storage ? { storage } : {}) };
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
    const { db, transcripts, paths, appVersion } = this.options;

    return this.run('export', async (signal, onProgress) => {
      transcripts.flushAll();
      const exported = await exportAll({
        db,
        estimateDatabaseBytes: this.options.estimateDatabaseBytes,
        dir: paths.history,
        workspaceRoot: paths.workspaces,
        appVersion,
        out,
        signal,
        onProgress,
        readable: () => this.readable(),
        features: await this.options.features.exportData()
      });

      return { path: exported.path, bytes: exported.bytes, totalBytes: exported.bytes };
    });
  }

  /** Says what a file would bring in, and remembers it for `import`. */
  async preview(path: string): Promise<ImportPreview> {
    this.assertIdle();
    this.picked = null;
    const preview = await previewImport(path, this.options.db).catch((e) => {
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

    const { db, paths } = this.options;

    return this.run('import', async (signal, onProgress) => {
      const imported = await applyImport({
        path,
        db,
        dir: paths.history,
        workspaceRoot: paths.workspaces,
        importFeature: this.options.features.importData,
        signal,
        onProgress
      });

      return { message: copy.system.data.imported(imported.chats, imported.skippedChats) };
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

    scheduleClear(this.options.paths);
  }

  /** As `scheduleClear`, for settings, keys, skills, plugins and features' settings too. */
  scheduleReset(): void {
    if (this.busy) {
      throw new Error(copy.system.data.waitExport);
    }

    scheduleReset(this.options.paths);
  }

  /** Copies for reading, beside the data the importer uses. */
  private async *readable() {
    const used = new Set<string>();
    for (const thread of await this.options.threads.list()) {
      let name = `readable/chats/${exportFileName(thread.title).replace(/\.md$/, '')}`;
      if (used.has(name)) {
        name += `-${thread.id.slice(0, 8)}`;
      }

      used.add(name);
      yield { path: `${name}.md`, content: threadToMarkdown(thread.title, await this.options.transcripts.load(thread.id)) };
    }

    for (const artifact of await this.options.artifacts.allDocuments()) {
      yield { path: `readable/documents/${artifact.id}-${exportFileName(artifact.title)}`, content: artifact.markdown };
    }
  }

  private send(progress: DataProgress) {
    this.current = progress;
    this.sentAt = Date.now();
    this.options.onProgress(progress);
  }

  private async run(
    op: DataProgress['op'],
    work: (signal: AbortSignal, onProgress: (progress: Progress) => void) => Promise<Partial<DataProgress>>
  ): Promise<DataProgress> {
    if (this.busy) {
      return this.current!;
    }

    const abort = new AbortController();
    this.abort = abort;
    const tick = (progress: Progress) => {
      const stage = progress.finishing ? 'finishing' : 'running';
      if (stage === this.current?.stage && Date.now() - this.sentAt < SEND_EVERY_MS) {
        return;
      }

      this.send({ op, stage, phase: progress.phase, done: progress.done, total: progress.total, bytes: progress.bytes, totalBytes: progress.totalBytes });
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
