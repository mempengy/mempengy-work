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
  counts: { chats: number; projects: number; artifacts: number; attachments: number; workspaceFiles: number };
  /** Every file in the zip except this one, with its size and SHA-256. A file missing here, or not matching, is refused. */
  files: Record<string, ManifestFile>;
}

/** Database tables in the order they can be inserted (parents first). A table that should not travel goes in `NOT_EXPORTED`. */
export const TABLES = [
  'workspaces',
  'projects',
  'threads',
  'items',
  'thread_meta',
  'chat_modes',
  'side_chats',
  'artifacts',
  'artifact_versions',
  'comments',
  'lg_checkpoints',
  'lg_writes',
  'lg_messages',
  'token_usage'
] as const;
/** Tables made after the first exports: a file from before has no part for them, and is still whole. */
export const ADDED_LATER: ReadonlySet<string> = new Set<string>(['lg_messages']);
/** Claims expire by themselves, and the search index is rebuilt as rows are added. */
// A file carries a document's text; the importing side builds its blocks (and those of its versions) from it, with IDs of its own.
export const NOT_EXPORTED: readonly string[] = [
  'migrations_workspaces',
  'migrations_workspaces_lock',
  'migrations_threads',
  'migrations_threads_lock',
  'migrations_artifacts',
  'migrations_artifacts_lock',
  'migrations_comments',
  'migrations_comments_lock',
  'migrations_checkpoints',
  'migrations_checkpoints_lock',
  'migrations_usage',
  'migrations_usage_lock',
  'doc_blocks',
  'doc_block_versions',
  'artifact_claim_waits',
  'artifact_claims',
  // What each stored blob is worth to its owner: a record of the store, rebuilt as an import saves its blobs.
  'blob_usage',
  // The computers joined to this server and their keys: they belong to the server, not to a user's data, and a key must never be copied out.
  'compute_runtimes',
  'compute_join_tokens',
  // What the sign-in last said about each person (groups, uid): the server's own record of an identity provider, not user data.
  'compute_identities',
  // Git accounts hold secrets sealed with this server's key, and their servers and uses go with them: a person signs in again elsewhere.
  'repo_credentials',
  'repo_credential_uses',
  'git_servers',
  'git_accounts',
  'git_account_uses',
  'migrations_compute',
  'migrations_compute_lock',
  // Who is running each chat right now: a fact about this server and this moment, not data to move.
  'run_leases',
  'migrations_leases',
  'migrations_leases_lock',
  // What the server processes share: sign-in sessions, pairing codes, bus overflow. A fact about this deployment, never a person's data.
  'server_sessions',
  'server_pairing_codes',
  'server_bus_overflow',
  'server_login_states',
  'server_auth_cache',
  'migrations_state',
  'migrations_state_lock',
  // The container each user has on this server and what it asked for: facts about this deployment.
  'container_leases',
  'container_submissions',
  'oauth_pending_states',
  'container_join_tokens',
  'container_credentials',
  'container_writes',
  // Who is renewing a sign-in just now.
  'renewal_locks',
  'migrations_renewals',
  'migrations_renewals_lock',
  'migrations_containers',
  'migrations_containers_lock',
  // Settings, keys, skills, plugins and saved work of a server with containers, which is not exported.
  'user_documents',
  'user_archives',
  'saved_work_parts',
  'saved_work',
  'migrations_user-files',
  'migrations_user-files_lock'
];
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
  workspaces: { owner_id: 'same' },
  projects: { owner_id: 'same', workspace_id: { row: 'workspaces' }, folder_path: 'path' },
  threads: {
    owner_id: 'same',
    project_id: { row: 'projects' },
    parent_thread_id: { row: 'threads' },
    workspace_id: { row: 'workspaces' },
    workspace: 'path',
    sandbox: 'local'
  },
  items: { id: 'new-id', thread_id: PART_OF_CHAT, json: 'transcript' },
  thread_meta: { thread_id: PART_OF_CHAT },
  chat_modes: { thread_id: PART_OF_CHAT },
  side_chats: { thread_id: PART_OF_CHAT },
  artifacts: { id: { row: 'artifacts' }, owner_id: 'same', thread_id: PART_OF_CHAT, markdown: 'links' },
  artifact_versions: { id: 'new-id', doc_id: { row: 'artifacts', isPartOf: 'always' }, markdown: 'links' },
  comments: { id: { row: 'comments' }, owner_id: 'same', thread_id: PART_OF_CHAT, parent_id: { row: 'comments' }, doc_id: { row: 'artifacts' }, body: 'links' },
  lg_checkpoints: { thread: { row: 'threads', isPartOf: 'unless-here' } },
  lg_writes: { thread: { row: 'threads', isPartOf: 'unless-here' }, checkpoint_id: 'same', task_id: 'same', path: 'same' },
  lg_messages: { thread: { row: 'threads', isPartOf: 'unless-here' } },
  token_usage: { id: 'new-id', owner_id: 'same', thread_id: { row: 'threads', isPartOf: 'unless-here' } }
};

export const tablePath = (table: TableName) => `data/${table}.jsonl`;
export const MANIFEST = 'manifest.json';
/** A feature's part of the export: what it keeps in its own database. */
export const featurePath = (id: string) => `features/${id}.json`;
/** The id of the feature a part belongs to, or undefined when the name is not a feature's part. */
export const featureOfPath = (name: string) => /^features\/([a-z][a-z0-9-]*)\.json$/.exec(name)?.[1];

function encodeValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { $b64: Buffer.from(value).toString('base64') };
  }

  return typeof value === 'bigint' ? Number(value) : value;
}

/** Blobs travel as `{ "$b64": "..." }` so every row stays one line of plain JSON. */
export function encodeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = encodeValue(value);
  }

  return out;
}

export function decodeValue(value: unknown): string | number | Uint8Array | null {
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
