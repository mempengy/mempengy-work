import type { PermissionMode, ThreadMode } from '../../shared/events';
import { index, integer, primaryKey, sqliteTable, text, blob, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

/** What a chat is: the user's own, a side chat, a huddle member's work log, or a background worker's. */
export type ThreadKind = 'chat' | 'side' | 'agent' | 'worker';
/**
 * Where a chat's title came from: nothing said yet, made from the first message or a side chat's source, written by a model, or
 * chosen (by the user, or by the app for a chat it names itself). Only the first two may be replaced by a generated title.
 */
export type TitleSource = 'default' | 'provisional' | 'generated' | 'user';

/** The one description of the database. Change it here, run `npm run db:generate`, and commit the SQL it writes to `drizzle/`. */

export const workspaces = sqliteTable('workspaces', {
  id: text().primaryKey(),
  name: text().notNull(),
  createdAt: integer('created_at').notNull()
});

export const projects = sqliteTable('projects', {
  id: text().primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  instructions: text().notNull().default(''),
  folderPath: text('folder_path'),
  /** JSON list of further folders the project's chats may work in, beside the main one (`folderPath`). */
  extraFolders: text('extra_folders').notNull().default('[]'),
  /** Work and code each have their own projects. */
  mode: text().$type<ThreadMode>().notNull().default('work'),
  /** JSON list of command prefixes the user chose to always allow in this project. */
  allowedCommands: text('allowed_commands').notNull().default('[]'),
  createdAt: integer('created_at').notNull()
});

export const threads = sqliteTable('threads', {
  id: text().primaryKey(),
  title: text().notNull(),
  /** Null only until `backfillThreadIdentity` has seen a row written before this was recorded. */
  titleSource: text('title_source').$type<TitleSource>(),
  /** Null only until `backfillThreadIdentity` has seen a row written before this was recorded. */
  kind: text().$type<ThreadKind>(),
  workspace: text(),
  model: text().notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  projectId: text('project_id'),
  parentThreadId: text('parent_thread_id'),
  workspaceId: text('workspace_id'),
  /** 'work' (documents and artifacts) or 'code' (a coding agent); fixed when the chat is created. */
  mode: text().$type<ThreadMode>().notNull().default('work'),
  /** Plan mode: the agent may look but not change anything until the user approves its plan. */
  plan: integer({ mode: 'boolean' }).notNull().default(false),
  /** What the agent may do without asking, for this chat. Null (chats from before this existed) follows the default in settings. */
  permission: text().$type<PermissionMode>(),
  /** Whether this chat's commands run in the sandbox. Null follows its parent chat, else the setting. */
  sandbox: integer({ mode: 'boolean' }),
  /** The user let this chat use the computer ("Allow in this chat" on the access card). */
  computerAccess: integer('computer_access', { mode: 'boolean' }).notNull().default(false),
  /** The high-risk apps the user allowed for this chat, by bundle id. */
  computerApps: text('computer_apps', { mode: 'json' }).$type<string[]>().notNull().default([])
});

export const items = sqliteTable(
  'items',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    kind: text().notNull(),
    json: text().notNull(),
    at: integer().notNull()
  },
  (table) => [index('items_thread').on(table.threadId, table.id)]
);

export const threadMeta = sqliteTable('thread_meta', {
  threadId: text('thread_id')
    .primaryKey()
    .references(() => threads.id, { onDelete: 'cascade' }),
  queue: text(),
  usage: text()
});

/** The modes a feature has switched on for a chat: a row means on. A feature names its own modes; the core only keeps them. */
export const chatModes = sqliteTable(
  'chat_modes',
  {
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    feature: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.threadId, table.feature] })]
);

export const sideChats = sqliteTable('side_chats', {
  threadId: text('thread_id')
    .primaryKey()
    .references(() => threads.id, { onDelete: 'cascade' }),
  sourceType: text('source_type').notNull(),
  sourceLabel: text('source_label').notNull(),
  quote: text().notNull()
});

/**
 * Where background workers were kept before the workers feature had a database of its own. Nothing writes it now: the feature moves the
 * rows to its own database on first start, and reads this table only to tell which old chats were workers.
 */
export const legacyWorkers = sqliteTable('workers', {
  threadId: text('thread_id')
    .primaryKey()
    .references(() => threads.id, { onDelete: 'cascade' }),
  parentThreadId: text('parent_thread_id').notNull(),
  name: text().notNull(),
  branch: text().notNull(),
  path: text().notNull(),
  /** The commit the worktree started from, so its changes can be shown as base..branch. */
  baseCommit: text('base_commit').notNull(),
  /** running | done | failed | stopped | interrupted | merged | discarded */
  status: text().notNull(),
  summary: text().notNull().default(''),
  /** Set when the parent has been told the worker finished. */
  notified: integer({ mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull()
});

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    markdown: text().notNull(),
    version: integer().notNull(),
    /** Goes up by one on every change to a document's text, the user's and an agent's. Blocks are stamped with it, so a stale write is told apart per block. */
    revision: integer().notNull().default(1),
    updatedAt: integer('updated_at').notNull(),
    userEdited: integer('user_edited').notNull().default(0),
    kind: text().notNull().default('doc'),
    /** `office` artifacts only: the .docx/.xlsx/.pptx file itself. `markdown` then holds a text rendering of it, for search and for the agent. */
    bytes: blob({ mode: 'buffer' }),
    /** `office` artifacts only: `docx`, `xlsx` or `pptx`. */
    format: text(),
    /** Who made the current text: 'user', 'persona' or 'agent:<thread id>'. */
    actor: text().notNull().default('persona'),
    /** Null for artifacts made before this was recorded. */
    createdAt: integer('created_at'),
    /** Who the artifact is by, set once when it is made. Null when an old artifact's author is not known. */
    author: text(),
    /** A huddle member's name as it was, for a forked or imported chat that no longer has the member. */
    authorName: text('author_name'),
    /** Who made the last change, a rename included. `actor` stays with the text. Null (old rows) means `actor`. */
    editor: text(),
    editorName: text('editor_name')
  },
  (table) => [index('artifacts_thread').on(table.threadId, table.updatedAt)]
);

export const artifactVersions = sqliteTable(
  'artifact_versions',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    docId: integer('doc_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    version: integer().notNull(),
    title: text().notNull(),
    markdown: text().notNull(),
    bytes: blob({ mode: 'buffer' }),
    at: integer().notNull(),
    /** Who made the text this version holds. */
    actor: text().notNull().default('persona')
  },
  (table) => [index('artifact_versions_doc').on(table.docId, table.id)]
);

export const comments = sqliteTable(
  'comments',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => comments.id, { onDelete: 'cascade' }),
    quote: text().notNull().default(''),
    /** A QuoteAnchor as JSON: what surrounds the quote. */
    anchor: text(),
    /** What the comment was made on, once edits have changed its quote: an earlier version may bring those words back. */
    originalQuote: text('original_quote'),
    /** A SlidePin as JSON: where on a presentation the comment points. */
    pin: text(),
    /** The IDs (JSON array) of the document blocks the quote lies in, so that it is followed inside them however they move. */
    blockIds: text('block_ids'),
    /** Those blocks' text when the quote was last placed: what an edit to them is compared with. */
    blockText: text('block_text'),
    body: text().notNull(),
    author: text().notNull(),
    resolved: integer().notNull().default(0),
    createdAt: integer('created_at').notNull(),
    docId: integer('doc_id').notNull().default(0)
  },
  (table) => [index('comments_thread').on(table.threadId, table.id)]
);

/** LangGraph checkpoints, written through by SqliteSaver. */
export const lgCheckpoints = sqliteTable(
  'lg_checkpoints',
  {
    thread: text().notNull(),
    ns: text().notNull(),
    id: text().notNull(),
    checkpoint: blob({ mode: 'buffer' }).notNull(),
    metadata: blob({ mode: 'buffer' }).notNull(),
    parent: text()
  },
  (table) => [primaryKey({ columns: [table.thread, table.ns, table.id] })]
);

export const lgWrites = sqliteTable(
  'lg_writes',
  {
    thread: text().notNull(),
    ns: text().notNull(),
    checkpointId: text('checkpoint_id').notNull(),
    taskId: text('task_id').notNull(),
    idx: integer().notNull(),
    channel: text().notNull(),
    value: blob({ mode: 'buffer' }).notNull(),
    path: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.thread, table.ns, table.checkpointId, table.taskId, table.idx] })]
);

/** One row per finished model call. No link to `threads`: what was spent stays counted after a chat is deleted. */
export const tokenUsage = sqliteTable(
  'token_usage',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    at: integer().notNull(),
    threadId: text('thread_id'),
    provider: text().notNull(),
    model: text().notNull(),
    /** All tokens sent, including the cached ones counted again below. */
    input: integer().notNull(),
    output: integer().notNull(),
    cacheRead: integer('cache_read').notNull(),
    cacheWrite: integer('cache_write').notNull(),
    /** False when the provider answered without token counts; the numbers above are then zero. */
    reported: integer({ mode: 'boolean' }).notNull()
  },
  (table) => [index('token_usage_at').on(table.at), index('token_usage_thread').on(table.threadId)]
);

/**
 * The blocks of a document, in order: the only stored form of a `doc` artifact's text. A block's ID is given when it is made and kept
 * from then on. `text` is a Markdown fragment; `tight` says the next block follows with no blank line.
 */
export const docBlocks = sqliteTable(
  'doc_blocks',
  {
    id: text().primaryKey(),
    artifactId: integer('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** A sortable key (see shared/position-keys): an insert or a move writes this one row. */
    position: text().notNull(),
    text: text().notNull(),
    tight: integer({ mode: 'boolean' }).notNull().default(false),
    /** The artifact revision whose change last touched this block's text. */
    changedIn: integer('changed_in').notNull().default(1)
  },
  (table) => [index('doc_blocks_artifact').on(table.artifactId, table.position)]
);

/** A version of a document: a copy of its ordered block list. Restoring one brings back the same block IDs. */
export const docBlockVersions = sqliteTable(
  'doc_block_versions',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    versionId: integer('version_id')
      .notNull()
      .references(() => artifactVersions.id, { onDelete: 'cascade' }),
    blockId: text('block_id').notNull(),
    position: integer().notNull(),
    text: text().notNull(),
    tight: integer({ mode: 'boolean' }).notNull().default(false)
  },
  (table) => [index('doc_block_versions_version').on(table.versionId, table.position)]
);

/** The members waiting for a part another holds, in the order they asked. */
export const artifactClaimWaits = sqliteTable(
  'artifact_claim_waits',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    artifactId: integer('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    part: text().notNull(),
    /** The `doc_blocks` ID a section or paragraph wait is for; empty for a part that is not a block of a document. */
    blockId: text('block_id').notNull().default(''),
    actor: text().notNull()
  },
  (table) => [uniqueIndex('artifact_claim_waits_place').on(table.artifactId, table.actor, table.part, table.blockId)]
);

/** A member's claim on part of an artifact: "I am working on this section". It expires unless renewed, or its holder waits for an answer. */
export const artifactClaims = sqliteTable(
  'artifact_claims',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    artifactId: integer('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** heading:<text>, slide:<n>, range:<Sheet>!<A1:C9>, node:<id>, or page. */
    part: text().notNull(),
    /** The `doc_blocks` ID a section or paragraph lock is on; empty for a part that is not a block of a document. */
    blockId: text('block_id').notNull().default(''),
    /** The member, as an actor ('agent:<thread id>'). */
    actor: text().notNull(),
    expiresAt: integer('expires_at').notNull()
  },
  (table) => [uniqueIndex('artifact_claims_block').on(table.artifactId, table.part, table.blockId)]
);
