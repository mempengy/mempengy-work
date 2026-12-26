import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import yazl from 'yazl';
import { wrapSqliteDatabase, type AppDb } from '../persistence';
import { encodeRow, featurePath, FORMAT, FORMAT_VERSION, MANIFEST, tablePath, TABLES, type Manifest, type ManifestFile, type TableName } from './format';
import { copy } from '../../themes/active';

export interface Progress {
  /** What is being written, in words: "Chats", "Documents", "Attachments", "Workspace files". */
  phase: string;
  done?: number;
  total?: number;
  bytes: number;
  totalBytes: number;
  /** The last step has no percentage: closing the file. */
  finishing?: boolean;
}

export interface ExportOptions {
  db: DatabaseSync;
  /** The folder that holds `attachments/` and `contrib/`. */
  dir: string;
  workspaceRoot: string;
  appVersion: string;
  /** Where the zip goes. It is written under a `.part` name first and renamed when complete. */
  out: string;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  /** Plain-reading copies (Markdown) made from the database; the importer ignores them. */
  readable?: () => Iterable<{ path: string; content: string }> | AsyncIterable<{ path: string; content: string }>;
  /** What each feature keeps in a database of its own, by feature id. Each goes in as `features/<id>.json`. */
  features?: Record<string, unknown>;
}

const SKIP_DIRS = new Set(['node_modules']);

interface FileItem {
  abs: string;
  name: string;
  size: number;
}

/** Regular files under `root`, as zip names under `prefix`. Links are skipped: they could lead outside the folder. */
function listFiles(root: string, prefix: string): FileItem[] {
  const out: FileItem[] = [];
  const walk = (abs: string) => {
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }

    for (const name of names) {
      const path = join(abs, name);
      let st;
      try {
        st = lstatSync(path);
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) {
          walk(path);
        }
      } else if (st.isFile()) {
        out.push({ abs: path, name: `${prefix}/${relative(root, path).split(sep).join('/')}`, size: st.size });
      }
    }
  };

  walk(root);

  return out;
}

/** A phase label per table: what the person sees while it is written. */
const PHASE: Partial<Record<TableName, string>> = {
  artifacts: copy.system.export.documents,
  artifact_versions: copy.system.export.documents,
  comments: copy.system.export.documents
};

export class ExportCancelled extends Error {
  constructor() {
    super(copy.system.export.cancelled);
  }
}

interface Report {
  (patch?: Partial<Progress>): void;
}

interface ZipOutput {
  zip: yazl.ZipFile;
  finished: Promise<void>;
  /** Stops writing and closes the file. */
  abort: () => void;
}

function openZip(file: string): ZipOutput {
  const sink = createWriteStream(file);
  const zip = new yazl.ZipFile();
  const finished = new Promise<void>((resolve, reject) => {
    sink.once('finish', resolve);
    sink.once('error', reject);
    zip.outputStream.once('error', reject);
  });
  finished.catch(() => {});
  zip.outputStream.pipe(sink);
  const abort = () => {
    (zip.outputStream as unknown as Readable).destroy();
    sink.destroy();
  };

  return { zip, finished, abort };
}

/** Adds one entry and waits until the zip has taken all of it, so files are opened one at a time. Returns its size and checksum. */
function addEntry(zip: yazl.ZipFile, source: Readable, name: string, onBytes: (length: number) => void): Promise<ManifestFile> {
  return new Promise<ManifestFile>((resolve, reject) => {
    const hash = createHash('sha256');
    let size = 0;
    let written: ManifestFile;
    const tap = new Transform({
      transform(chunk: Buffer, _e, cb) {
        hash.update(chunk);
        size += chunk.length;
        onBytes(chunk.length);
        cb(null, chunk);
      },
      flush(cb) {
        written = { size, sha256: hash.digest('hex') };
        cb();
      }
    });
    tap.once('end', () => resolve(written));
    tap.once('error', reject);
    source.once('error', (e) => tap.destroy(e));
    zip.addReadStream(source.pipe(tap), name);
  });
}

/** Rows as JSON Lines, in 64 KB pieces, built via Kysely without SQLite `rowid`. */
async function* tableLines(appDb: AppDb, table: TableName, report: Report): AsyncGenerator<Buffer> {
  let query = appDb.selectFrom(table as never).selectAll();
  if (table === 'items') {
    query = query.orderBy('thread_id' as never, 'asc').orderBy('id' as never, 'asc');
  }

  const rows = (await query.execute()) as Record<string, SQLOutputValue>[];
  let buf = '';
  let seen = '';
  let chats = 0;
  for (const row of rows) {
    buf += `${JSON.stringify(encodeRow(row))}\n`;
    if (table === 'items' && row.thread_id !== seen) {
      seen = String(row.thread_id);
      chats++;
      if (chats % 5 === 0) {
        report({ done: chats });
      }
    }

    if (buf.length > 65536) {
      yield Buffer.from(buf);
      buf = '';
    }
  }

  if (buf) {
    yield Buffer.from(buf);
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** What one export works with. */
interface ExportRun {
  options: ExportOptions;
  appDb: AppDb;
  report: Report;
  aborted: () => void;
  add: (source: Readable, name: string) => Promise<void>;
  countTable: (table: TableName) => Promise<number>;
  schemaVersion: number;
}

async function addTables(run: ExportRun, chatsTotal: number) {
  for (const table of TABLES) {
    run.aborted();
    const isChatsPhase = !PHASE[table];
    run.report({ phase: PHASE[table] ?? copy.system.export.chats, ...(isChatsPhase ? { done: 0, total: chatsTotal } : { done: undefined, total: undefined }) });
    await run.add(Readable.from(tableLines(run.appDb, table, run.report)), tablePath(table));
  }
}

/** The files on disk, one phase at a time. A file that went away since it was listed is left out. */
async function addFiles(run: ExportRun, phase: string, files: FileItem[]) {
  run.report({ phase, done: 0, total: files.length });
  let done = 0;
  for (const file of files) {
    run.aborted();
    if (isFile(file.abs)) {
      await run.add(createReadStream(file.abs), file.name);
      run.report({ done: ++done });
    }
  }
}

/** The plain-reading copies. */
async function addTexts(run: ExportRun) {
  const text = (name: string, content: string) => run.add(Readable.from([Buffer.from(content)]), name);
  run.report({ phase: copy.system.export.readable, done: undefined, total: undefined });
  if (run.options.readable) {
    for await (const row of run.options.readable()) {
      run.aborted();
      await text(row.path, row.content);
    }
  }
}

/** What the features keep in databases of their own. Each is one JSON file; the importer hands it back to the feature of that id. */
async function addFeatureParts(run: ExportRun) {
  for (const [id, part] of Object.entries(run.options.features ?? {})) {
    run.aborted();
    await run.add(Readable.from([Buffer.from(JSON.stringify(part))]), featurePath(id));
  }
}

async function buildManifest(
  run: ExportRun,
  files: Record<string, ManifestFile>,
  counts: Pick<Manifest['counts'], 'chats' | 'attachments' | 'workspaceFiles'>
): Promise<Manifest> {
  const { options, countTable, schemaVersion } = run;

  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: options.appVersion,
    dbSchemaVersion: schemaVersion,
    exportedAt: Date.now(),
    workspaceRoot: options.workspaceRoot,
    counts: {
      chats: counts.chats,
      projects: await countTable('projects'),
      artifacts: await countTable('artifacts'),
      attachments: counts.attachments,
      workspaceFiles: counts.workspaceFiles
    },
    files
  };
}

export async function exportAll(options: ExportOptions): Promise<{ path: string; bytes: number }> {
  const { db } = options;
  const appDb = wrapSqliteDatabase(db);
  const attachments = listFiles(join(options.dir, 'attachments'), 'attachments');
  const workspace = listFiles(options.workspaceRoot, 'workspaces');
  const countTable = async (table: TableName) => {
    const row = (await appDb
      .selectFrom(table as never)
      .select((eb) => eb.fn.countAll().as('n'))
      .executeTakeFirst()) as { n: number | string | bigint } | undefined;

    return Number(row?.n ?? 0);
  };
  const schemaRow = db
    .prepare("SELECT COALESCE(MAX(step), 0) AS n FROM _feature_migrations WHERE feature_id = 'core'")
    .get() as { n: number };
  const schemaVersion = Number(schemaRow.n);
  const chatsTotal = await countTable('threads');
  const dbBytes = Number((db.prepare('SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size').get() as { n: number }).n);
  const contrib = listFiles(join(options.dir, 'contrib'), 'contrib');
  const fileBytes = [...attachments, ...contrib, ...workspace].reduce((total, file) => total + file.size, 0);
  const totalBytes = dbBytes + fileBytes;

  const manifestFiles: Record<string, ManifestFile> = {};
  let bytes = 0;
  let last: Progress = { phase: copy.system.export.chats, bytes: 0, totalBytes };
  const report: Report = (patch = {}) => {
    last = { ...last, ...patch, bytes, totalBytes };
    options.onProgress?.(last);
  };

  const aborted = () => {
    if (options.signal?.aborted) {
      throw new ExportCancelled();
    }
  };

  const part = `${options.out}.part`;
  const { zip, finished, abort } = openZip(part);
  options.signal?.addEventListener('abort', abort, { once: true });
  const add = async (source: Readable, name: string) => {
    manifestFiles[name] = await addEntry(zip, source, name, (length) => {
      bytes += length;
      report();
    });
  };

  const run: ExportRun = { options, appDb, report, aborted, add, countTable, schemaVersion };

  try {
    await addTables(run, chatsTotal);
    await addFiles(run, copy.system.import.attachments, attachments);
    await addFiles(run, copy.system.export.chats, contrib);
    await addFiles(run, copy.system.import.workspaceFiles, workspace);
    await addTexts(run);
    await addFeatureParts(run);

    aborted();
    report({ finishing: true });
    const manifest = await buildManifest(run, manifestFiles, {
      chats: chatsTotal,
      attachments: attachments.filter((file) => !file.name.endsWith('.json')).length,
      workspaceFiles: workspace.length
    });
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2)), MANIFEST);
    zip.addBuffer(Buffer.from(README), 'README.txt');
    zip.end();
    await finished;
    aborted();
    renameSync(part, options.out);

    return { path: options.out, bytes: statSync(options.out).size };
  } catch (e) {
    abort();
    rmSync(part, { force: true });
    if (options.signal?.aborted) {
      throw new ExportCancelled();
    }

    throw e;
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
}

const README = copy.system.export.readme;
