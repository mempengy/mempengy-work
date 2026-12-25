import type { ImportShift } from './shift';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { join, basename, sep } from 'node:path';
import { copy } from '../../themes/active';
import { orm } from '../migrations';
import { backfillThreadIdentity } from '../thread-identity';
import { buildImportedBlocks } from './import-blocks';
import { ImportError } from './import-error';
import { linesOf } from './import-lines';
import type { ImportOptions, ImportResult } from './import';
import { ADDED_LATER, COLUMN_RULES, decodeValue, tablePath, TABLES, type ColumnRule, type Manifest, type TableName } from './format';

type Row = Record<string, unknown>;

/** Documents named in text as `[[doc:12|Title]]`; when ids shift on import these follow. */
function shiftLinks(text: string, offset: number): string {
  return offset
    ? text.replace(/(\\*\[\\*\[(?:doc|flow|a2ui|html|office):[ \t]*)(\d+)/g, (_match, before: string, id: string) => before + (Number(id) + offset))
    : text;
}

/** Saved chat items also name documents as `"artifactId":12` in their tool records. */
export function shiftArtifactRefs(json: string, offset: number): string {
  return offset
    ? shiftLinks(json, offset).replace(/("artifactId"\s*:\s*)(\d+)/g, (_match, before: string, id: string) => before + (Number(id) + offset))
    : json;
}

/** What the rows of one import share while they go in. Rows are remembered by the id they have in the file. */
interface RowImport {
  db: DatabaseSync;
  /** Inserts the columns both sides have; one only the file has is dropped, one only this app has keeps its default. Returns whether a row was added. */
  insert: (table: TableName, row: Row) => boolean;
  /** How far the numbers of the file's rows move so that they do not collide with the ones here. */
  offsets: Map<TableName, number>;
  /** A path under the other machine's workspace folder, moved under this one. */
  relocate: (path: unknown) => unknown;
  /** The chats that were here before. */
  haveThreads: Set<string>;
  added: Map<TableName, Set<unknown>>;
  /** Rows of the file left out, because they (or what they are part of) were already here. */
  skipped: Map<TableName, Set<unknown>>;
  result: ImportResult;
}

function makeInsert(db: DatabaseSync): RowImport['insert'] {
  const columns = new Map<string, Set<string>>();
  const colsOf = (table: string) =>
    columns.get(table) ??
    columns.set(table, new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name))).get(table)!;
  const stmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  return (table, row) => {
    const have = colsOf(table);
    const keys = Object.keys(row).filter((key) => have.has(key));
    const sql = `INSERT OR IGNORE INTO ${table} (${keys.map((key) => `"${key}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    let st = stmts.get(sql);
    if (!st) {
      stmts.set(sql, (st = db.prepare(sql)));
    }

    return Number(st.run(...keys.map((key): SQLInputValue => decodeValue(row[key]))).changes) > 0;
  };
}

const isReference = (rule: ColumnRule) => typeof rule === 'object';

/** Whether what this row is part of came in, so that it may too. */
function belongsHere(run: RowImport, rules: [string, ColumnRule][], row: Row): boolean {
  return rules.every(([column, rule]) => {
    if (!isReference(rule) || !rule.isPartOf) {
      return true;
    }

    return rule.isPartOf === 'always' ? run.added.get(rule.row)!.has(row[column]) : !run.skipped.get(rule.row)!.has(row[column]);
  });
}

/** One value as it should read here. */
function valueHere(run: RowImport, rule: ColumnRule, value: unknown): unknown {
  if (isReference(rule)) {
    // Ids start at 1: a 0 means "none", as a null does.
    return typeof value === 'number' && value > 0 ? value + (run.offsets.get(rule.row) ?? 0) : value;
  }

  const artifactOffset = run.offsets.get('artifacts') ?? 0;
  if (rule === 'links' || rule === 'transcript') {
    const shift = rule === 'links' ? shiftLinks : shiftArtifactRefs;

    return typeof value === 'string' ? shift(value, artifactOffset) : value;
  }

  return rule === 'path' ? run.relocate(value) : value;
}

/** Spending has no id to tell it by, so a row that says exactly the same counts as already here. */
function isUsageHere(db: DatabaseSync, row: Row): boolean {
  const columns = ['at', 'provider', 'model', 'input', 'output', 'cache_read', 'cache_write'];

  return !!db
    .prepare(`SELECT 1 FROM token_usage WHERE ${columns.map((column) => `${column} = ?`).join(' AND ')} AND thread_id IS ?`)
    .get(...columns.map((column) => decodeValue(row[column])), (row.thread_id as string | null) ?? null);
}

function isHere(run: RowImport, table: TableName, row: Row): boolean {
  if (table === 'threads') {
    return run.haveThreads.has(row.id as string);
  }

  return table === 'token_usage' && isUsageHere(run.db, row);
}

function importRow(run: RowImport, table: TableName, row: Row): boolean {
  const rules = Object.entries(COLUMN_RULES[table] ?? {});
  if (!belongsHere(run, rules, row) || isHere(run, table, row)) {
    return false;
  }

  const moved = { ...row };
  for (const [column, rule] of rules) {
    if (rule === 'new-id' || rule === 'local') {
      delete moved[column];
    } else if (column in moved) {
      moved[column] = valueHere(run, rule, row[column]);
    }
  }

  return run.insert(table, moved);
}

function startRowImport(options: ImportOptions, manifest: Manifest): RowImport {
  const { db } = options;
  const highestId = (table: TableName) => Number((db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get() as { n: number }).n);
  const setPerTable = () => new Map(TABLES.map((table) => [table, new Set<unknown>()]));

  return {
    db,
    insert: makeInsert(db),
    offsets: new Map(TABLES.filter((table) => isReference(COLUMN_RULES[table]?.id ?? 'same')).map((table) => [table, highestId(table)])),
    relocate: (path) =>
      typeof path === 'string' && path.startsWith(manifest.workspaceRoot + sep) ? options.workspaceRoot + path.slice(manifest.workspaceRoot.length) : path,
    haveThreads: new Set((db.prepare('SELECT id FROM threads').all() as { id: string }[]).map((row) => row.id)),
    added: setPerTable(),
    skipped: setPerTable(),
    result: { chats: 0, skippedChats: 0, artifacts: 0, attachments: 0, workspaceFiles: 0, memoryNotes: 0 }
  };
}

function insertTable(run: RowImport, table: TableName, temporaryDir: string) {
  for (const line of linesOf(join(temporaryDir, basename(tablePath(table))))) {
    const row = JSON.parse(line) as Row;
    const outcome = importRow(run, table, row) ? run.added : run.skipped;
    outcome.get(table)!.add(row.id);
  }
}

/** All the rows of the export in one transaction. */
/** What an import brought in, for the features to take their part of: the chats, and where the documents and comments went. */
export interface ImportedRows {
  importedChatIds: ReadonlySet<string>;
  shift: ImportShift;
}

export function insertRows(options: ImportOptions, manifest: Manifest, temporaryDir: string): ImportedRows & { result: ImportResult } {
  const { db } = options;
  const run = startRowImport(options, manifest);
  db.exec('BEGIN IMMEDIATE');
  try {
    const inFile = TABLES.filter((table) => tablePath(table) in manifest.files || !ADDED_LATER.has(table));
    for (const table of inFile) {
      insertTable(run, table, temporaryDir);
    }

    // Chats from an export made before the kind and the title's source were recorded.
    backfillThreadIdentity(orm(db));
    // A file carries a document's text; the blocks it is made of are built here, once.
    buildImportedBlocks(db);

    run.result.chats = run.added.get('threads')!.size;
    run.result.skippedChats = run.skipped.get('threads')!.size;
    run.result.artifacts = run.added.get('artifacts')!.size;
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw new ImportError(copy.system.import.failed(e instanceof Error ? e.message : String(e)));
  }

  const shiftBy = (table: TableName) => (id: number) => Number(valueHere(run, { row: table }, id));

  return {
    result: run.result,
    importedChatIds: new Set([...run.added.get('threads')!].map(String)),
    shift: { artifact: shiftBy('artifacts'), comment: shiftBy('comments'), links: (text) => String(valueHere(run, 'links', text)) }
  };
}
