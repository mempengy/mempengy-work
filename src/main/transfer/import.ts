import { createHash } from 'node:crypto';
import { closeSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Transform, Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import yauzl from 'yauzl';
import { decodeValue, FORMAT, FORMAT_VERSION, MANIFEST, MEMORY, safeEntryName, tablePath, TABLES, type Manifest, type TableName } from './format';
import type { Progress } from './export';
import { copy } from '../../themes/active';

/** An error whose text is fit to show: it says what is wrong with the file and what to do. */
export class ImportError extends Error {}
export class ImportCancelled extends Error {
  constructor() {
    super(copy.system.import.cancelled);
  }
}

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
  new Promise<yauzl.ZipFile>((res, rej) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false, strictFileNames: false }, (e, z) =>
      e || !z ? rej(e ?? new Error(copy.system.import.cannotOpen)) : res(z)
    )
  );

const streamOf = (zip: yauzl.ZipFile, entry: yauzl.Entry) =>
  new Promise<Readable>((res, rej) => zip.openReadStream(entry, (e, s) => (e || !s ? rej(e ?? new Error(copy.system.import.cannotRead)) : res(s))));

async function readAll(zip: yauzl.ZipFile, entry: yauzl.Entry, max: number): Promise<Buffer> {
  if (entry.uncompressedSize > max) {
    throw new ImportError(copy.system.import.notLike);
  }

  const chunks: Buffer[] = [];
  for await (const c of await streamOf(zip, entry)) {
    chunks.push(c as Buffer);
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
    const entries = new Map<string, yauzl.Entry>();
    await new Promise<void>((res, rej) => {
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
      zip.once('end', res);
      zip.once('error', rej);
      zip.readEntry();
    });
    const me = entries.get(MANIFEST);
    if (!me) {
      throw new ImportError(copy.system.import.notExport);
    }

    let manifest: Manifest;
    try {
      manifest = JSON.parse((await readAll(zip, me, MAX_MANIFEST)).toString('utf8'));
    } catch (e) {
      throw e instanceof ImportError ? e : new ImportError(copy.system.import.badManifest);
    }

    if (manifest?.format !== FORMAT || typeof manifest.formatVersion !== 'number' || typeof manifest.files !== 'object' || !manifest.counts) {
      throw new ImportError(copy.system.import.notExport);
    }

    if (manifest.formatVersion > FORMAT_VERSION || manifest.dbSchemaVersion > currentSchemaVersion) {
      throw new ImportError(copy.system.import.newer);
    }

    for (const [name, e] of entries) {
      if (name === MANIFEST || name.endsWith('/') || name === 'README.txt') {
        continue;
      }

      const f = manifest.files[name];
      if (!f || f.size !== e.uncompressedSize) {
        throw new ImportError(copy.system.import.changed);
      }
    }

    for (const name of Object.keys(manifest.files)) {
      if (!entries.has(name)) {
        throw new ImportError(copy.system.import.missingParts);
      }
    }

    for (const t of TABLES) {
      if (!entries.has(tablePath(t))) {
        throw new ImportError(copy.system.import.missingData);
      }
    }

    return { zip, entries, manifest };
  } catch (e) {
    zip.close();
    throw e;
  }
}

/** Reads a small `.jsonl` straight from the zip. */
async function* zipLines(z: Zip, name: string): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of await streamOf(z.zip, z.entries.get(name)!)) {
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
  const z = await openExport(path, schemaVersionOf(db));
  try {
    const have = new Set((db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((r) => r.id));
    let existingChats = 0;
    for await (const line of zipLines(z, tablePath('threads'))) {
      if (have.has(JSON.parse(line).id)) {
        existingChats++;
      }
    }

    return {
      fileName: basename(path),
      exportedAt: z.manifest.exportedAt,
      appVersion: z.manifest.appVersion,
      counts: z.manifest.counts,
      existingChats,
      bytes: statSync(path).size
    };
  } finally {
    z.zip.close();
  }
}

function* linesOf(file: string): Generator<string> {
  const fd = openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  let rest: Buffer = Buffer.alloc(0);
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) {
        break;
      }

      const chunk = Buffer.concat([rest, buf.subarray(0, n)]);
      let start = 0;
      let i;
      while ((i = chunk.indexOf(10, start)) >= 0) {
        if (i > start) {
          yield chunk.toString('utf8', start, i);
        }

        start = i + 1;
      }

      rest = chunk.subarray(start);
    }

    if (rest.length) {
      yield rest.toString('utf8');
    }
  } finally {
    closeSync(fd);
  }
}

type Row = Record<string, unknown>;

/** Chat text and tool records name documents as `[[doc:12|Title]]` and `"artifactId":12`; when ids shift on import these follow. */
export function shiftArtifactRefs(json: string, offset: number): string {
  if (!offset) {
    return json;
  }

  return json
    .replace(/(\\*\[\\*\[(?:doc|flow|a2ui|html|office):[ \t]*)(\d+)/g, (_m, pre: string, id: string) => pre + (Number(id) + offset))
    .replace(/("artifactId"\s*:\s*)(\d+)/g, (_m, pre: string, id: string) => pre + (Number(id) + offset));
}

export interface ImportOptions {
  path: string;
  db: DatabaseSync;
  /** The folder that holds `attachments/` and `contrib/`. */
  dir: string;
  workspaceRoot: string;
  memory: { add(text: string): unknown };
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
}

export async function applyImport(o: ImportOptions): Promise<ImportResult> {
  const { db } = o;
  const aborted = () => {
    if (o.signal?.aborted) {
      throw new ImportCancelled();
    }
  };

  const z = await openExport(o.path, schemaVersionOf(db));
  const tmp = mkdtempSync(join(tmpdir(), 'pengy-import-'));
  const totalBytes = Object.values(z.manifest.files).reduce((n, f) => n + f.size, 0);
  let bytes = 0;
  let last: Progress = { phase: copy.system.import.checking, bytes: 0, totalBytes };
  const report = (patch: Partial<Progress> = {}) => {
    last = { ...last, ...patch, bytes, totalBytes };
    o.onProgress?.(last);
  };

  try {
    // 1. Read every part once: check its checksum, and keep the database files on disk for the next step. Nothing is changed yet.
    report();
    for (const [name, f] of Object.entries(z.manifest.files)) {
      aborted();
      const hash = createHash('sha256');
      const tap = new Transform({
        transform(chunk: Buffer, _e, cb) {
          hash.update(chunk);
          bytes += chunk.length;
          report();
          cb(null, chunk);
        }
      });
      const src = await streamOf(z.zip, z.entries.get(name)!);
      await pipeline(src, tap, name.startsWith('data/') ? createWriteStream(join(tmp, basename(name))) : new Writable({ write: (_c, _e, cb) => cb() }));
      if (hash.digest('hex') !== f.sha256) {
        throw new ImportError(copy.system.import.checksum);
      }
    }

    aborted();

    // 2. All the rows in one go. Nothing here waits, so the rest of the app cannot write in between, and a failure undoes it all.
    report({ phase: copy.system.import.adding, finishing: true });
    const result = insertRows(o, z.manifest, tmp);

    // 3. Files, then memory. Files already here are kept.
    report({ phase: copy.system.import.attachments, finishing: false });
    const fileEntries = [...z.entries.keys()].filter((n) => n.startsWith('attachments/') || n.startsWith('contrib/') || n.startsWith('workspaces/'));
    let done = 0;
    for (const name of fileEntries) {
      if (name.endsWith('/')) {
        continue;
      }

      aborted();
      const dest = destOf(o, name);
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
      await pipeline(await streamOf(z.zip, z.entries.get(name)!), createWriteStream(part));
      renameSync(part, dest);
      if (name.startsWith('workspaces/')) {
        result.workspaceFiles++;
      } else if (name.startsWith('attachments/') && !name.endsWith('.json')) {
        result.attachments++;
      }
    }

    const memEntry = z.entries.get(MEMORY);
    if (memEntry) {
      try {
        for (const n of JSON.parse((await readAll(z.zip, memEntry, MAX_MANIFEST)).toString('utf8')) as { text?: unknown }[]) {
          if (typeof n?.text !== 'string') {
            continue;
          }

          try {
            o.memory.add(n.text);
            result.memoryNotes++;
          } catch {
            /* a full or duplicate note is not worth failing the import for */
          }
        }
      } catch {
        /* an unreadable memory file leaves memory as it is */
      }
    }

    return result;
  } finally {
    z.zip.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The path a zip entry lands on, or null if it would leave its folder. */
function destOf(o: ImportOptions, name: string): string | null {
  const [top, ...rest] = name.split('/');
  const root = resolve(top === 'workspaces' ? o.workspaceRoot : join(o.dir, top === 'contrib' ? 'contrib' : 'attachments'));
  const dest = resolve(root, ...rest);

  return dest.startsWith(root + sep) ? dest : null;
}

function insertRows(o: ImportOptions, manifest: Manifest, tmp: string): ImportResult {
  const { db } = o;
  const result: ImportResult = { chats: 0, skippedChats: 0, artifacts: 0, attachments: 0, workspaceFiles: 0, memoryNotes: 0 };
  const columns = new Map<string, Set<string>>();
  const colsOf = (t: string) =>
    columns.get(t) ?? columns.set(t, new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))).get(t)!;
  const stmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  /** Inserts the columns both sides have; one only the file has is dropped, one only this app has keeps its default. Returns whether a row was added. */
  const insert = (table: TableName, row: Row, drop: string[] = []): boolean => {
    const have = colsOf(table);
    const keys = Object.keys(row).filter((k) => have.has(k) && !drop.includes(k));
    const sql = `INSERT OR IGNORE INTO ${table} (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    let st = stmts.get(sql);
    if (!st) {
      stmts.set(sql, (st = db.prepare(sql)));
    }

    return Number(st.run(...keys.map((k): SQLInputValue => decodeValue(row[k]))).changes) > 0;
  };

  const max = (table: string) => Number((db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get() as { n: number }).n);
  const off = { artifacts: max('artifacts'), comments: max('comments'), messages: max('huddle_messages') };
  const num = (v: unknown, by: number) => (typeof v === 'number' ? v + by : v);
  const underOld = (p: unknown) =>
    typeof p === 'string' && p.startsWith(manifest.workspaceRoot + sep) ? o.workspaceRoot + p.slice(manifest.workspaceRoot.length) : p;

  const haveThreads = new Set((db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((r) => r.id));
  const skip = new Set<string>();
  const skipHuddles = new Set<string>();
  const doneArtifacts = new Set<number>();
  const doneMessages = new Set<number>();
  const rows = function* (t: TableName): Generator<Row> {
    for (const line of linesOf(join(tmp, basename(tablePath(t))))) {
      yield JSON.parse(line) as Row;
    }
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of TABLES) {
      for (const r of rows(t)) {
        const thread = r.thread_id ?? r.thread;
        if (typeof thread === 'string' && skip.has(thread) && t !== 'threads') {
          continue;
        }

        switch (t) {
          case 'projects':
            insert(t, { ...r, folder_path: underOld(r.folder_path) });
            break;
          case 'threads':
            if (haveThreads.has(r.id as string)) {
              (skip.add(r.id as string), result.skippedChats++);
            } else if (insert(t, { ...r, workspace: underOld(r.workspace) })) {
              result.chats++;
            }

            break;
          case 'items':
            insert(t, { ...r, json: shiftArtifactRefs(String(r.json), off.artifacts) }, ['id']);
            break;
          case 'workers':
            insert(t, { ...r, path: underOld(r.path) });
            break;
          case 'huddles':
            insert(t, r) || skipHuddles.add(r.id as string);
            break;
          case 'huddle_members':
            if (!skipHuddles.has(r.huddle_id as string)) {
              insert(t, r);
            }

            break;
          case 'huddle_messages':
            if (skipHuddles.has(r.huddle_id as string)) {
              break;
            }

            if (
              insert(t, {
                ...r,
                id: num(r.id, off.messages),
                root_id: num(r.root_id, off.messages),
                artifact_id: num(r.artifact_id, off.artifacts),
                comment_id: num(r.comment_id, off.comments)
              })
            ) {
              doneMessages.add(r.id as number);
            }

            break;
          case 'huddle_inbox':
            if (doneMessages.has(r.message_id as number)) {
              insert(t, { ...r, message_id: num(r.message_id, off.messages) }, ['id']);
            }

            break;
          case 'artifacts':
            if (insert(t, { ...r, id: num(r.id, off.artifacts) })) {
              (doneArtifacts.add(r.id as number), result.artifacts++);
            }

            break;
          case 'artifact_versions':
            if (doneArtifacts.has(r.doc_id as number)) {
              insert(t, { ...r, doc_id: num(r.doc_id, off.artifacts) }, ['id']);
            }

            break;
          case 'comments':
            insert(t, {
              ...r,
              id: num(r.id, off.comments),
              parent_id: num(r.parent_id, off.comments),
              doc_id: Number(r.doc_id) > 0 ? num(r.doc_id, off.artifacts) : r.doc_id
            });
            break;
          case 'token_usage': {
            const dup = db
              .prepare(
                'SELECT 1 FROM token_usage WHERE at = ? AND provider = ? AND model = ? AND input = ? AND output = ? AND cache_read = ? AND cache_write = ? AND thread_id IS ?'
              )
              .get(
                r.at as number,
                r.provider as string,
                r.model as string,
                r.input as number,
                r.output as number,
                r.cache_read as number,
                r.cache_write as number,
                (r.thread_id as string | null) ?? null
              );
            if (!dup) {
              insert(t, r, ['id']);
            }

            break;
          }

          default:
            insert(t, r);
        }
      }
    }

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw new ImportError(copy.system.import.failed(e instanceof Error ? e.message : String(e)));
  }

  return result;
}
