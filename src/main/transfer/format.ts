import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';

/** The one description of the export file. A new reader must keep reading old versions; bump `FORMAT_VERSION` only when a reader could misread a file. */
export const FORMAT = 'pengy-export';
export const FORMAT_VERSION = 1;

export interface ManifestFile {
  size: number;
  sha256: string;
}
export interface Manifest {
  format: typeof FORMAT;
  formatVersion: number;
  appVersion: string;
  /** How many database migrations the exporting app had run. A newer file than this app cannot be read. */
  dbSchemaVersion: number;
  exportedAt: number;
  /** Where app-managed workspaces lived when exported, so paths that point into it can follow to a new Mac. */
  workspaceRoot: string;
  counts: { chats: number; projects: number; artifacts: number; attachments: number; workspaceFiles: number; memoryNotes: number };
  /** Every file in the zip except this one, with its size and SHA-256. A file missing here, or not matching, is refused. */
  files: Record<string, ManifestFile>;
}

/** Database tables in the order they can be inserted (parents first). A table that should not travel goes in `NOT_EXPORTED`. */
export const TABLES = [
  'workspaces',
  'projects',
  'hats',
  'huddle_teams',
  'threads',
  'items',
  'thread_meta',
  'chat_modes',
  'side_chats',
  'workers',
  'huddles',
  'huddle_members',
  'huddle_messages',
  'huddle_questions',
  'huddle_inbox',
  'artifacts',
  'artifact_versions',
  'comments',
  'chat_hats',
  'lg_checkpoints',
  'lg_writes',
  'token_usage'
] as const;
/** Tables made after the first exports: a file from before has no part for them, and is still whole. */
export const ADDED_LATER: ReadonlySet<string> = new Set(['huddle_questions']);
/** Claims expire by themselves, and the search index is rebuilt as rows are added. */
// A file carries a document's text; the importing side builds its blocks (and those of its versions) from it, with IDs of its own.
export const NOT_EXPORTED: readonly string[] = ['doc_blocks', 'doc_block_versions', 'artifact_claim_waits', 'artifact_claims', 'items_fts', 'artifacts_fts'];
export type TableName = (typeof TABLES)[number];

/** Another row, named by its id. Numbers are given out again on import, so they move with the row they name; text ids stay the same. */
interface RowReference {
  row: TableName;
  /**
   * The row is part of that one. `always`: it comes in only when that one does. `unless-here`: it also comes in when the file does not
   * have that one (spending and checkpoints can outlive their chat), but not when that one was already here.
   */
  isPartOf?: 'always' | 'unless-here';
}

/**
 * What an import must know about a column:
 * - a `RowReference`; on a table's own `id`, that its numbers are kept apart from the ones already here because others name them
 * - `new-id`: a number nothing refers to, given out afresh
 * - `path`: a place on the other machine, which may be under its workspace folder
 * - `links`: text that can name documents as `[[doc:12|Title]]`
 * - `transcript`: JSON that can name them that way and as `"artifactId":12`
 * - `local`: a safety choice made on the other machine, left behind so that the default applies here
 * - `same`: an id that means the same everywhere (or LangGraph's own `path`, which is a step in its graph and not a file)
 */
export type ColumnRule = RowReference | 'new-id' | 'local' | 'path' | 'links' | 'transcript' | 'same';

const PART_OF_CHAT = { row: 'threads', isPartOf: 'always' } as const;

/** The columns that cannot simply be copied. A test fails when a table gains an id, a foreign key or a path that is not described here. */
export const COLUMN_RULES: Partial<Record<TableName, Record<string, ColumnRule>>> = {
  projects: { workspace_id: { row: 'workspaces' }, folder_path: 'path' },
  threads: {
    project_id: { row: 'projects' },
    parent_thread_id: { row: 'threads' },
    workspace_id: { row: 'workspaces' },
    focus_hat_id: 'same',
    workspace: 'path',
    sandbox: 'local'
  },
  items: { id: 'new-id', thread_id: PART_OF_CHAT, json: 'transcript' },
  thread_meta: { thread_id: PART_OF_CHAT },
  chat_modes: { thread_id: PART_OF_CHAT },
  side_chats: { thread_id: PART_OF_CHAT },
  workers: { thread_id: PART_OF_CHAT, parent_thread_id: { row: 'threads' }, path: 'path' },
  huddles: { thread_id: PART_OF_CHAT },
  huddle_members: { thread_id: PART_OF_CHAT, huddle_id: { row: 'huddles', isPartOf: 'always' }, hat_id: 'same' },
  huddle_messages: {
    id: { row: 'huddle_messages' },
    huddle_id: { row: 'huddles', isPartOf: 'always' },
    root_id: { row: 'huddle_messages' },
    artifact_id: { row: 'artifacts' },
    comment_id: { row: 'comments' },
    body: 'links'
  },
  huddle_questions: {
    id: { row: 'huddle_questions' },
    huddle_id: { row: 'huddles', isPartOf: 'always' },
    message_id: { row: 'huddle_messages' },
    question: 'links',
    answer: 'links'
  },
  huddle_inbox: { id: 'new-id', message_id: { row: 'huddle_messages', isPartOf: 'always' } },
  artifacts: { id: { row: 'artifacts' }, thread_id: PART_OF_CHAT, markdown: 'links' },
  artifact_versions: { id: 'new-id', doc_id: { row: 'artifacts', isPartOf: 'always' }, markdown: 'links' },
  comments: { id: { row: 'comments' }, thread_id: PART_OF_CHAT, parent_id: { row: 'comments' }, doc_id: { row: 'artifacts' }, body: 'links' },
  chat_hats: { thread_id: PART_OF_CHAT },
  lg_checkpoints: { thread: { row: 'threads', isPartOf: 'unless-here' } },
  lg_writes: { thread: { row: 'threads', isPartOf: 'unless-here' }, checkpoint_id: 'same', task_id: 'same', path: 'same' },
  token_usage: { id: 'new-id', thread_id: { row: 'threads', isPartOf: 'unless-here' } }
};

export const tablePath = (table: TableName) => `data/${table}.jsonl`;
export const MANIFEST = 'manifest.json';
/** A feature's part of the export: what it keeps in its own database. */
export const featurePath = (id: string) => `features/${id}.json`;
/** The id of the feature a part belongs to, or undefined when the name is not a feature's part. */
export const featureOfPath = (name: string) => /^features\/([a-z][a-z0-9-]*)\.json$/.exec(name)?.[1];
export const MEMORY = 'memory.json';

function encodeValue(value: SQLOutputValue): unknown {
  if (value instanceof Uint8Array) {
    return { $b64: Buffer.from(value).toString('base64') };
  }

  return typeof value === 'bigint' ? Number(value) : value;
}

/** Blobs travel as `{ "$b64": "..." }` so every row stays one line of plain JSON. */
export function encodeRow(row: Record<string, SQLOutputValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = encodeValue(value);
  }

  return out;
}

export function decodeValue(value: unknown): SQLInputValue {
  if (value && typeof value === 'object' && '$b64' in value && typeof value.$b64 === 'string') {
    return Buffer.from(value.$b64, 'base64');
  }

  if (value === null || typeof value === 'number' || typeof value === 'string') {
    return value;
  }

  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }

  throw new Error('The file has a value this version cannot read.');
}

/** A path inside the zip we are willing to read or write: relative, forward slashes, no way out of its folder. */
export function safeEntryName(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    return false;
  }

  return !name.split('/').some((part) => part === '..');
}
