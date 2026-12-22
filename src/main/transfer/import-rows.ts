import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { join, basename, sep } from 'node:path';
import { copy } from '../../themes/active';
import { orm } from '../migrations';
import { backfillThreadIdentity } from '../thread-identity';
import { ImportError } from './import-error';
import { linesOf } from './import-lines';
import type { ImportOptions, ImportResult } from './import';
import { decodeValue, tablePath, TABLES, type Manifest, type TableName } from './format';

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

/** What the table handlers share while the rows of one import go in. */
interface RowImport {
  db: DatabaseSync;
  /** Inserts the columns both sides have; one only the file has is dropped, one only this app has keeps its default. Returns whether a row was added. */
  insert: (table: TableName, row: Row, drop?: string[]) => boolean;
  /** How far the ids of the file's rows move so that they do not collide with the ones here. */
  offsets: { artifacts: number; comments: number; messages: number };
  /** A path under the other machine's workspace folder, moved under this one. */
  relocate: (path: unknown) => unknown;
  haveThreads: Set<string>;
  skippedThreads: Set<string>;
  skippedHuddles: Set<string>;
  addedArtifacts: Set<number>;
  addedMessages: Set<number>;
  result: ImportResult;
}

function makeInsert(db: DatabaseSync): RowImport['insert'] {
  const columns = new Map<string, Set<string>>();
  const colsOf = (table: string) =>
    columns.get(table) ??
    columns.set(table, new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name))).get(table)!;
  const stmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  return (table, row, drop = []) => {
    const have = colsOf(table);
    const keys = Object.keys(row).filter((key) => have.has(key) && !drop.includes(key));
    const sql = `INSERT OR IGNORE INTO ${table} (${keys.map((key) => `"${key}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    let st = stmts.get(sql);
    if (!st) {
      stmts.set(sql, (st = db.prepare(sql)));
    }

    return Number(st.run(...keys.map((key): SQLInputValue => decodeValue(row[key]))).changes) > 0;
  };
}

const shifted = (value: unknown, by: number) => (typeof value === 'number' ? value + by : value);

function insertThread(run: RowImport, row: Row) {
  if (run.haveThreads.has(row.id as string)) {
    run.skippedThreads.add(row.id as string);
    run.result.skippedChats++;
  } else if (run.insert('threads', { ...row, workspace: run.relocate(row.workspace) })) {
    run.result.chats++;
  }
}

function insertHuddleMessage(run: RowImport, row: Row) {
  if (run.skippedHuddles.has(row.huddle_id as string)) {
    return;
  }

  const moved = {
    ...row,
    id: shifted(row.id, run.offsets.messages),
    root_id: shifted(row.root_id, run.offsets.messages),
    artifact_id: shifted(row.artifact_id, run.offsets.artifacts),
    comment_id: shifted(row.comment_id, run.offsets.comments)
  };
  if (run.insert('huddle_messages', moved)) {
    run.addedMessages.add(row.id as number);
  }
}

function insertTokenUsage(run: RowImport, row: Row) {
  const dup = run.db
    .prepare(
      'SELECT 1 FROM token_usage WHERE at = ? AND provider = ? AND model = ? AND input = ? AND output = ? AND cache_read = ? AND cache_write = ? AND thread_id IS ?'
    )
    .get(
      row.at as number,
      row.provider as string,
      row.model as string,
      row.input as number,
      row.output as number,
      row.cache_read as number,
      row.cache_write as number,
      (row.thread_id as string | null) ?? null
    );
  if (!dup) {
    run.insert('token_usage', row, ['id']);
  }
}

/** The tables whose rows need more than a plain insert. */
const HANDLERS: Partial<Record<TableName, (run: RowImport, row: Row) => void>> = {
  projects: (run, row) => void run.insert('projects', { ...row, folder_path: run.relocate(row.folder_path) }),
  threads: insertThread,
  items: (run, row) => void run.insert('items', { ...row, json: shiftArtifactRefs(String(row.json), run.offsets.artifacts) }, ['id']),
  workers: (run, row) => void run.insert('workers', { ...row, path: run.relocate(row.path) }),
  huddles: (run, row) => {
    if (!run.insert('huddles', row)) {
      run.skippedHuddles.add(row.id as string);
    }
  },
  huddle_members: (run, row) => {
    if (!run.skippedHuddles.has(row.huddle_id as string)) {
      run.insert('huddle_members', row);
    }
  },
  huddle_messages: insertHuddleMessage,
  huddle_inbox: (run, row) => {
    if (run.addedMessages.has(row.message_id as number)) {
      run.insert('huddle_inbox', { ...row, message_id: shifted(row.message_id, run.offsets.messages) }, ['id']);
    }
  },
  artifacts: (run, row) => {
    if (run.insert('artifacts', { ...row, id: shifted(row.id, run.offsets.artifacts) })) {
      run.addedArtifacts.add(row.id as number);
      run.result.artifacts++;
    }
  },
  artifact_versions: (run, row) => {
    if (run.addedArtifacts.has(row.doc_id as number)) {
      run.insert('artifact_versions', { ...row, doc_id: shifted(row.doc_id, run.offsets.artifacts) }, ['id']);
    }
  },
  comments: (run, row) =>
    void run.insert('comments', {
      ...row,
      id: shifted(row.id, run.offsets.comments),
      parent_id: shifted(row.parent_id, run.offsets.comments),
      doc_id: Number(row.doc_id) > 0 ? shifted(row.doc_id, run.offsets.artifacts) : row.doc_id
    }),
  token_usage: insertTokenUsage
};

function startRowImport(options: ImportOptions, manifest: Manifest): RowImport {
  const { db } = options;
  const max = (table: string) => Number((db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get() as { n: number }).n);

  return {
    db,
    insert: makeInsert(db),
    offsets: { artifacts: max('artifacts'), comments: max('comments'), messages: max('huddle_messages') },
    relocate: (path) =>
      typeof path === 'string' && path.startsWith(manifest.workspaceRoot + sep) ? options.workspaceRoot + path.slice(manifest.workspaceRoot.length) : path,
    haveThreads: new Set((db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((row) => row.id)),
    skippedThreads: new Set(),
    skippedHuddles: new Set(),
    addedArtifacts: new Set(),
    addedMessages: new Set(),
    result: { chats: 0, skippedChats: 0, artifacts: 0, attachments: 0, workspaceFiles: 0, memoryNotes: 0 }
  };
}

function insertTable(run: RowImport, table: TableName, temporaryDir: string) {
  const handle = HANDLERS[table];
  for (const line of linesOf(join(temporaryDir, basename(tablePath(table))))) {
    const row = JSON.parse(line) as Row;
    const thread = row.thread_id ?? row.thread;
    if (typeof thread === 'string' && run.skippedThreads.has(thread) && table !== 'threads') {
      continue;
    }

    if (handle) {
      handle(run, row);
    } else {
      run.insert(table, row);
    }
  }
}

/** All the rows of the export in one transaction. */
export function insertRows(options: ImportOptions, manifest: Manifest, temporaryDir: string): ImportResult {
  const { db } = options;
  const run = startRowImport(options, manifest);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of TABLES) {
      insertTable(run, table, temporaryDir);
    }

    // Chats from an export made before the kind and the title's source were recorded.
    backfillThreadIdentity(orm(db));

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw new ImportError(copy.system.import.failed(e instanceof Error ? e.message : String(e)));
  }

  return run.result;
}
