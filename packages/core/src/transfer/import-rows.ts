import type { ImportShift } from './shift';
import { sql, type Kysely } from 'kysely';
import type { AppDatabase, AppDb } from '../domains';
import { join, basename, sep } from 'node:path';
import { copy } from '@mempengy/themes/active';
import type { Progress } from './export';
import { ImportError } from './import-error';
import { linesOf } from './import-lines';
import { ADDED_LATER, COLUMN_RULES, decodeValue, tablePath, TABLES, type ColumnRule, type Manifest, type TableName } from './format';

export interface ImportResult {
  chats: number;
  skippedChats: number;
  artifacts: number;
  attachments: number;
  workspaceFiles: number;
}

export interface ImportOptions {
  path: string;
  db: AppDb;
  /** The folder that holds `attachments/` and `contrib/`. */
  dir: string;
  workspaceRoot: string;
  /** Hands a feature its part of the file once the chats are in. Left out, the parts are not read. */
  importFeature?: (id: string, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) => void | Promise<void>;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}

type Row = Record<string, unknown>;

/** Documents named in text as `[[doc:12|Title]]`; when ids shift on import these follow. */
function shiftLinks(text: string, offset: number): string {
  return offset ? text.replace(/(\\*\[\\*\[(?:[a-z][a-z0-9]*):[ \t]*)(\d+)/g, (_match, before: string, id: string) => before + (Number(id) + offset)) : text;
}

/** Saved chat items also name documents as `"artifactId":12` in their tool records. */
export function shiftArtifactRefs(json: string, offset: number): string {
  return offset
    ? shiftLinks(json, offset).replace(/("artifactId"\s*:\s*)(\d+)/g, (_match, before: string, id: string) => before + (Number(id) + offset))
    : json;
}

/** What the rows of one import share while they go in. Rows are remembered by the id they have in the file. */
interface RowImport {
  db: Kysely<AppDatabase>;
  /** Inserts the columns both sides have; one only the file has is dropped, one only this app has keeps its default. Returns whether a row was added. */
  insert: (table: TableName, row: Row) => Promise<boolean>;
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

async function makeInsert(db: Kysely<AppDatabase>): Promise<RowImport['insert']> {
  const tables = await db.introspection.getTables();
  const columns = new Map(tables.map((table) => [table.name, new Set(table.columns.map((column) => column.name))]));

  return async (table, row) => {
    const have = columns.get(table);
    if (!have) {
      throw new Error(`Missing table: ${table}`);
    }

    const values = Object.fromEntries(
      Object.entries(row)
        .filter(([key]) => have.has(key))
        .map(([key, value]) => [key, decodeValue(value)])
    );
    const result = await db
      .insertInto(table)
      .values(values as never)
      .onConflict((conflict) => conflict.doNothing())
      .executeTakeFirst();

    return Number(result.numInsertedOrUpdatedRows) > 0;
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
async function isUsageHere(db: Kysely<AppDatabase>, row: Row): Promise<boolean> {
  const columns = ['at', 'provider', 'model', 'input', 'output', 'cache_read', 'cache_write'];
  const thread = row.thread_id ?? null;
  const predicates = columns.map((column) => sql`${sql.ref(column)} = ${decodeValue(row[column])}`);
  predicates.push(thread === null ? sql`thread_id IS NULL` : sql`thread_id = ${decodeValue(thread)}`);
  const result = await db
    .selectFrom('token_usage')
    .select('at')
    .where(sql<boolean>`${sql.join(predicates, sql` AND `)}`)
    .executeTakeFirst();

  return !!result;
}

async function isHere(run: RowImport, table: TableName, row: Row): Promise<boolean> {
  if (table === 'threads') {
    return run.haveThreads.has(row.id as string);
  }

  return table === 'token_usage' && isUsageHere(run.db, row);
}

async function importRow(run: RowImport, table: TableName, row: Row): Promise<boolean> {
  const rules = Object.entries(COLUMN_RULES[table] ?? {});
  if (!belongsHere(run, rules, row) || (await isHere(run, table, row))) {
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

async function startRowImport(db: Kysely<AppDatabase>, options: ImportOptions, manifest: Manifest): Promise<RowImport> {
  const offsets = new Map<TableName, number>();
  for (const table of TABLES) {
    if (isReference(COLUMN_RULES[table]?.id ?? 'same')) {
      const row = await sql<{ n: number }>`SELECT MAX(id) AS n FROM ${sql.table(table)}`.execute(db);
      offsets.set(table, Number(row.rows[0]?.n ?? 0));
    }
  }

  const setPerTable = () => new Map(TABLES.map((table) => [table, new Set<unknown>()]));

  return {
    db,
    insert: await makeInsert(db),
    offsets,
    relocate: (path) =>
      typeof path === 'string' && path.startsWith(manifest.workspaceRoot + sep) ? options.workspaceRoot + path.slice(manifest.workspaceRoot.length) : path,
    haveThreads: new Set((await db.selectFrom('threads').select('id').execute()).map((row) => row.id)),
    added: setPerTable(),
    skipped: setPerTable(),
    result: { chats: 0, skippedChats: 0, artifacts: 0, attachments: 0, workspaceFiles: 0 }
  };
}

async function insertTable(run: RowImport, table: TableName, temporaryDir: string) {
  for (const line of linesOf(join(temporaryDir, basename(tablePath(table))))) {
    const row = JSON.parse(line) as Row;
    const outcome = (await importRow(run, table, row)) ? run.added : run.skipped;
    outcome.get(table)!.add(row.id);
  }
}

/** All the rows of the export in one transaction. */
/** What an import brought in, for the features to take their part of: the chats, and where the documents and comments went. */
export interface ImportedRows {
  importedChatIds: ReadonlySet<string>;
  shift: ImportShift;
}

export async function insertRows(options: ImportOptions, manifest: Manifest, temporaryDir: string): Promise<ImportedRows & { result: ImportResult }> {
  let run: RowImport;
  try {
    run = await options.db.transaction().execute(async (tx) => {
      const pending = await startRowImport(tx, options, manifest);
      const inFile = TABLES.filter((table) => tablePath(table) in manifest.files || !ADDED_LATER.has(table));
      for (const table of inFile) {
        await insertTable(pending, table, temporaryDir);
      }

      for (const table of ['artifacts', 'comments'] as const) {
        await options.db.primitives.syncSequence?.(tx, table, 'id');
      }

      return pending;
    });
  } catch (e) {
    throw new ImportError(copy.system.import.failed(e instanceof Error ? e.message : String(e)));
  }

  run.result.chats = run.added.get('threads')!.size;
  run.result.skippedChats = run.skipped.get('threads')!.size;
  run.result.artifacts = run.added.get('artifacts')!.size;
  const shiftBy = (table: TableName) => (id: number) => Number(valueHere(run, { row: table }, id));

  return {
    result: run.result,
    importedChatIds: new Set([...run.added.get('threads')!].map(String)),
    shift: { artifact: shiftBy('artifacts'), comment: shiftBy('comments'), links: (text) => String(valueHere(run, 'links', text)) }
  };
}
