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
  'side_chats',
  'workers',
  'huddles',
  'huddle_members',
  'huddle_messages',
  'huddle_inbox',
  'artifacts',
  'artifact_versions',
  'comments',
  'chat_hats',
  'lg_checkpoints',
  'lg_writes',
  'token_usage'
] as const;
/** Claims expire by themselves, and the search index is rebuilt as rows are added. */
export const NOT_EXPORTED: readonly string[] = ['artifact_claims', 'items_fts'];
export type TableName = (typeof TABLES)[number];

export const tablePath = (table: TableName) => `data/${table}.jsonl`;
export const MANIFEST = 'manifest.json';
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
