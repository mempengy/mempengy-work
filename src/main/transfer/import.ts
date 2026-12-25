import type { ImportShift } from './shift';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Transform, Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DatabaseSync } from 'node:sqlite';
import yauzl from 'yauzl';
import { ADDED_LATER, featureOfPath, FORMAT, FORMAT_VERSION, MANIFEST, MEMORY, safeEntryName, tablePath, TABLES, type Manifest } from './format';
import type { Progress } from './export';
import { copy } from '../../themes/active';
import { ImportCancelled, ImportError } from './import-error';
import { insertRows, type ImportedRows } from './import-rows';

/** An error whose text is fit to show: it says what is wrong with the file and what to do. */
export { ImportCancelled, ImportError };

export interface ImportPreview {
  fileName: string;
  exportedAt: number;
  appVersion: string;
  counts: Manifest['counts'];
  /** Chats in the file that are already here, so the import will skip them. */
  existingChats: number;
  /** Size of the export file. */
  bytes: number;
}

export interface ImportResult {
  chats: number;
  skippedChats: number;
  artifacts: number;
  attachments: number;
  workspaceFiles: number;
  memoryNotes: number;
}

interface Zip {
  zip: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
  manifest: Manifest;
}

const MAX_MANIFEST = 64 * 1024 * 1024;
const MAX_ENTRIES = 2_000_000;

const openZipFile = (path: string) =>
  new Promise<yauzl.ZipFile>((resolve, rej) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false, strictFileNames: false }, (e, zip) =>
      e || !zip ? rej(e ?? new Error(copy.system.import.cannotOpen)) : resolve(zip)
    )
  );

const streamOf = (zip: yauzl.ZipFile, entry: yauzl.Entry) =>
  new Promise<Readable>((resolve, rej) =>
    zip.openReadStream(entry, (e, stream) => (e || !stream ? rej(e ?? new Error(copy.system.import.cannotRead)) : resolve(stream)))
  );

async function readAll(zip: yauzl.ZipFile, entry: yauzl.Entry, max: number): Promise<Buffer> {
  if (entry.uncompressedSize > max) {
    throw new ImportError(copy.system.import.notLike);
  }

  const chunks: Buffer[] = [];
  for await (const chunk of await streamOf(zip, entry)) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

const isSymlink = (e: yauzl.Entry) => ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

/** Opens the zip and checks everything that can be checked without reading the data: the manifest, the versions, the names. */
export async function openExport(path: string, currentSchemaVersion: number): Promise<Zip> {
  let zip: yauzl.ZipFile;
  try {
    zip = await openZipFile(path);
  } catch {
    throw new ImportError(copy.system.import.notExport);
  }

  try {
    const entries = await readEntries(zip);
    const manifest = await readManifest(zip, entries);
    checkManifest(manifest, currentSchemaVersion);
    checkParts(entries, manifest);

    return { zip, entries, manifest };
  } catch (e) {
    zip.close();
    throw e;
  }
}

/** The zip's entries by name, refusing too many of them and any name that could land outside its folder. */
async function readEntries(zip: yauzl.ZipFile): Promise<Map<string, yauzl.Entry>> {
  const entries = new Map<string, yauzl.Entry>();
  await new Promise<void>((resolve, rej) => {
    zip.on('entry', (e: yauzl.Entry) => {
      if (entries.size >= MAX_ENTRIES) {
        return rej(new ImportError(copy.system.import.tooManyParts));
      }

      if (!safeEntryName(e.fileName) || isSymlink(e)) {
        return rej(new ImportError(copy.system.import.unsafePath));
      }

      entries.set(e.fileName, e);
      zip.readEntry();
    });
    zip.once('end', resolve);
    zip.once('error', rej);
    zip.readEntry();
  });

  return entries;
}

async function readManifest(zip: yauzl.ZipFile, entries: Map<string, yauzl.Entry>): Promise<Manifest> {
  const me = entries.get(MANIFEST);
  if (!me) {
    throw new ImportError(copy.system.import.notExport);
  }

  try {
    const bytes = await readAll(zip, me, MAX_MANIFEST);

    return JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw e instanceof ImportError ? e : new ImportError(copy.system.import.badManifest);
  }
}

function checkManifest(manifest: Manifest, currentSchemaVersion: number) {
  if (manifest?.format !== FORMAT || typeof manifest.formatVersion !== 'number' || typeof manifest.files !== 'object' || !manifest.counts) {
    throw new ImportError(copy.system.import.notExport);
  }

  if (manifest.formatVersion > FORMAT_VERSION || manifest.dbSchemaVersion > currentSchemaVersion) {
    throw new ImportError(copy.system.import.newer);
  }
}

/** The zip holds what the manifest says, no more and no less, and the data of every table. */
function checkParts(entries: Map<string, yauzl.Entry>, manifest: Manifest) {
  for (const [name, e] of entries) {
    if (name === MANIFEST || name.endsWith('/') || name === 'README.txt') {
      continue;
    }

    const file = manifest.files[name];
    if (!file || file.size !== e.uncompressedSize) {
      throw new ImportError(copy.system.import.changed);
    }
  }

  for (const name of Object.keys(manifest.files)) {
    if (!entries.has(name)) {
      throw new ImportError(copy.system.import.missingParts);
    }
  }

  for (const table of TABLES) {
    if (!entries.has(tablePath(table)) && !ADDED_LATER.has(table)) {
      throw new ImportError(copy.system.import.missingData);
    }
  }
}

export { shiftArtifactRefs } from './import-rows';

/** Reads a small `.jsonl` straight from the zip. */
async function* zipLines(archive: Zip, name: string): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of await streamOf(archive.zip, archive.entries.get(name)!)) {
    rest += (chunk as Buffer).toString('utf8');
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i);
      rest = rest.slice(i + 1);
      if (line) {
        yield line;
      }
    }
  }

  if (rest) {
    yield rest;
  }
}

export const schemaVersionOf = (db: DatabaseSync) => Number((db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n);

/** What an import would do, without doing it. Closes the zip. */
export async function previewImport(path: string, db: DatabaseSync): Promise<ImportPreview> {
  const archive = await openExport(path, schemaVersionOf(db));
  try {
    const have = new Set((db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((row) => row.id));
    let existingChats = 0;
    for await (const line of zipLines(archive, tablePath('threads'))) {
      if (have.has(JSON.parse(line).id)) {
        existingChats++;
      }
    }

    return {
      fileName: basename(path),
      exportedAt: archive.manifest.exportedAt,
      appVersion: archive.manifest.appVersion,
      counts: archive.manifest.counts,
      existingChats,
      bytes: statSync(path).size
    };
  } finally {
    archive.zip.close();
  }
}

export interface ImportOptions {
  path: string;
  db: DatabaseSync;
  /** The folder that holds `attachments/` and `contrib/`. */
  dir: string;
  workspaceRoot: string;
  memory: { add(text: string): unknown };
  /** Hands a feature its part of the file once the chats are in. Left out, the parts are not read. */
  importFeature?: (id: string, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) => void;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}

export async function applyImport(options: ImportOptions): Promise<ImportResult> {
  const { db } = options;
  const aborted = () => {
    if (options.signal?.aborted) {
      throw new ImportCancelled();
    }
  };

  const archive = await openExport(options.path, schemaVersionOf(db));
  const temporaryDir = mkdtempSync(join(tmpdir(), 'pengy-import-'));
  const totalBytes = Object.values(archive.manifest.files).reduce((total, file) => total + file.size, 0);
  let bytes = 0;
  let last: Progress = { phase: copy.system.import.checking, bytes: 0, totalBytes };
  const report: Report = (patch = {}) => {
    last = { ...last, ...patch, bytes, totalBytes };
    options.onProgress?.(last);
  };

  try {
    // 1. Read every part once: check its checksum, and keep the database files on disk for the next step. Nothing is changed yet.
    report();
    await checkContents(archive, temporaryDir, aborted, (length) => {
      bytes += length;
      report();
    });
    aborted();

    // 2. All the rows in one go. Nothing here waits, so the rest of the app cannot write in between, and a failure undoes it all.
    report({ phase: copy.system.import.adding, finishing: true });
    const { result, ...imported } = insertRows(options, archive.manifest, temporaryDir);
    importFeatureParts(options, archive.manifest, temporaryDir, imported);

    // 3. Files, then memory. Files already here are kept.
    report({ phase: copy.system.import.attachments, finishing: false });
    await copyFiles({ options, archive, result, aborted, report });
    await importNotes(options, archive, result);

    return result;
  } finally {
    archive.zip.close();
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}

/** Where a part of the file is kept while the import runs. A feature's carries its folder in the name, so it cannot meet a table's. */
const partFileOf = (name: string) => (featureOfPath(name) ? `feature-${featureOfPath(name)}.json` : basename(name));

/** Each feature's part goes to the feature, which brings in what belongs to the chats that were added. One that fails does not undo the import. */
function importFeatureParts(options: ImportOptions, manifest: Manifest, temporaryDir: string, imported: ImportedRows) {
  for (const name of Object.keys(manifest.files)) {
    const id = featureOfPath(name);
    if (!id || !options.importFeature) {
      continue;
    }

    try {
      options.importFeature(id, JSON.parse(readFileSync(join(temporaryDir, partFileOf(name)), 'utf8')), imported.importedChatIds, imported.shift);
    } catch (e) {
      console.warn(`[import] The part of ${id} could not be brought in:`, e);
    }
  }
}

type Report = (patch?: Partial<Progress>) => void;

/** Checks the checksum of every part, keeping the database files in the temporary folder. */
async function checkContents(archive: Zip, temporaryDir: string, aborted: () => void, onBytes: (length: number) => void) {
  for (const [name, file] of Object.entries(archive.manifest.files)) {
    aborted();
    const hash = createHash('sha256');
    const tap = new Transform({
      transform(chunk: Buffer, _e, cb) {
        hash.update(chunk);
        onBytes(chunk.length);
        cb(null, chunk);
      }
    });
    const src = await streamOf(archive.zip, archive.entries.get(name)!);
    await pipeline(
      src,
      tap,
      name.startsWith('data/') || featureOfPath(name) ? createWriteStream(join(temporaryDir, partFileOf(name))) : new Writable({ write: (_c, _e, cb) => cb() })
    );
    if (hash.digest('hex') !== file.sha256) {
      throw new ImportError(copy.system.import.checksum);
    }
  }
}

interface FileCopy {
  options: ImportOptions;
  archive: Zip;
  result: ImportResult;
  aborted: () => void;
  report: Report;
}

/** Puts the attachments, feature files and workspace files in place, counting what was new into `result`. */
async function copyFiles({ options, archive, result, aborted, report }: FileCopy) {
  const fileEntries = [...archive.entries.keys()].filter(
    (name) => name.startsWith('attachments/') || name.startsWith('contrib/') || name.startsWith('workspaces/')
  );
  let done = 0;
  for (const name of fileEntries) {
    if (name.endsWith('/')) {
      continue;
    }

    aborted();
    const dest = destOf(options, name);
    if (!dest) {
      continue;
    }

    report({ phase: name.startsWith('workspaces/') ? copy.system.import.workspaceFiles : copy.system.import.attachments, done, total: fileEntries.length });
    done++;
    if (existsSync(dest)) {
      continue;
    }

    mkdirSync(dirname(dest), { recursive: true });
    const part = `${dest}.part`;
    await pipeline(await streamOf(archive.zip, archive.entries.get(name)!), createWriteStream(part));
    renameSync(part, dest);
    if (name.startsWith('workspaces/')) {
      result.workspaceFiles++;
    } else if (name.startsWith('attachments/') && !name.endsWith('.json')) {
      result.attachments++;
    }
  }
}

async function importNotes(options: ImportOptions, archive: Zip, result: ImportResult) {
  const memEntry = archive.entries.get(MEMORY);
  if (!memEntry) {
    return;
  }

  try {
    const bytes = await readAll(archive.zip, memEntry, MAX_MANIFEST);
    for (const note of JSON.parse(bytes.toString('utf8')) as { text?: unknown }[]) {
      if (typeof note?.text === 'string') {
        addNote(options, note.text, result);
      }
    }
  } catch {
    /* an unreadable memory file leaves memory as it is */
  }
}

function addNote(options: ImportOptions, text: string, result: ImportResult) {
  try {
    options.memory.add(text);
    result.memoryNotes++;
  } catch {
    /* a full or duplicate note is not worth failing the import for */
  }
}

/** The path a zip entry lands on, or null if it would leave its folder. */
function destOf(options: ImportOptions, name: string): string | null {
  const [top, ...rest] = name.split('/');
  const root = resolve(top === 'workspaces' ? options.workspaceRoot : join(options.dir, top === 'contrib' ? 'contrib' : 'attachments'));
  const dest = resolve(root, ...rest);

  return dest.startsWith(root + sep) ? dest : null;
}
