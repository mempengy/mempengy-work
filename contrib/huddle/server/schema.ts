import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Actor } from '../../../src/feature-api/shared';

/**
 * The huddle's tables, in a database of its own (see `steps.ts`). A chat or a document is named by its id here, but no foreign key
 * reaches the app's tables: they are in another file, so the huddle removes what belongs to a deleted chat itself.
 */

/** A huddle: a small team of hats working in one chat on its documents. One active huddle per chat. */
export const huddles = sqliteTable('huddles', {
  id: text().primaryKey(),
  /** The parent chat the huddle works in. */
  threadId: text('thread_id').notNull(),
  /** running | paused | ending | ended */
  status: text().$type<'running' | 'paused' | 'ending' | 'ended'>().notNull(),
  goal: text().notNull().default(''),
  budgetTokens: integer('budget_tokens').notNull(),
  /** Tokens are counted from here, so a new huddle does not count the chat's earlier work. */
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
  summary: text().notNull().default('')
});

/** One member: a hat with its own chat, which is the member's agent thread. */
export const huddleMembers = sqliteTable('huddle_members', {
  threadId: text('thread_id').primaryKey(),
  huddleId: text('huddle_id')
    .notNull()
    .references(() => huddles.id, { onDelete: 'cascade' }),
  hatId: text('hat_id').notNull(),
  name: text().notNull(),
  /** idle | running | queued | done | blocked | removed */
  status: text().$type<'idle' | 'running' | 'queued' | 'done' | 'blocked' | 'removed'>().notNull(),
  note: text().notNull().default(''),
  /** On call: no first take; it starts when someone calls it (a mention, a question, the facilitator). */
  onCall: integer('on_call', { mode: 'boolean' }).notNull().default(false),
  /** What it settled on the user's behalf, for the user to confirm in the final report. */
  assumptions: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: integer('created_at').notNull()
});

/** Messages on the floor (to: null) and in member-to-member threads (rootId names the first message). */
export const huddleMessages = sqliteTable('huddle_messages', {
  id: integer().primaryKey({ autoIncrement: true }),
  huddleId: text('huddle_id')
    .notNull()
    .references(() => huddles.id, { onDelete: 'cascade' }),
  /** The sender, as an actor: 'persona', 'user' or 'agent:<thread id>'. */
  from: text().notNull(),
  /** Null for the floor; else a member thread id or 'persona'. */
  to: text(),
  rootId: integer('root_id'),
  artifactId: integer('artifact_id'),
  /** The document comment this message belongs to, when it was asked about one. */
  commentId: integer('comment_id'),
  quote: text().notNull().default(''),
  body: text().notNull(),
  depth: integer().notNull().default(0),
  createdAt: integer('created_at').notNull()
});

/** What the experts, or the facilitator, asked the user during a huddle. The answers are the user's decisions, which every expert is told. */
export const huddleQuestions = sqliteTable(
  'huddle_questions',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    huddleId: text('huddle_id')
      .notNull()
      .references(() => huddles.id, { onDelete: 'cascade' }),
    /** Who asked, as an actor: 'persona' or 'agent:<thread id>'. */
    askedBy: text('asked_by').$type<Actor>().notNull(),
    /** The message that shows the question in the chat. */
    messageId: integer('message_id').notNull(),
    header: text().notNull().default(''),
    question: text().notNull(),
    options: text({ mode: 'json' }).$type<{ label: string; description?: string }[]>().notNull(),
    recommendation: text().notNull().default(''),
    /** What depends on the answer. */
    why: text().notNull().default(''),
    /** skipped: the user left it to the experts. unanswered: the huddle ended first. withdrawn: the expert who asked was removed. */
    status: text().$type<'open' | 'answered' | 'skipped' | 'unanswered' | 'withdrawn'>().notNull().default('open'),
    answer: text().notNull().default(''),
    createdAt: integer('created_at').notNull()
  },
  (table) => [index('huddle_questions_huddle').on(table.huddleId, table.status)]
);

/** Messages waiting for a recipient: a member's thread, or the parent chat for the facilitator. */
export const huddleInbox = sqliteTable(
  'huddle_inbox',
  {
    id: integer().primaryKey({ autoIncrement: true }),
    recipient: text().notNull(),
    messageId: integer('message_id')
      .notNull()
      .references(() => huddleMessages.id, { onDelete: 'cascade' }),
    delivered: integer({ mode: 'boolean' }).notNull().default(false)
  },
  (table) => [index('huddle_inbox_recipient').on(table.recipient, table.delivered)]
);

/** A custom expert the user made. Presets live in code (shared/hats). `model` null means the chat's own model. */
export const hats = sqliteTable('hats', {
  id: text().primaryKey(),
  name: text().notNull(),
  initials: text().notNull(),
  color: integer().notNull(),
  short: text().notNull().default(''),
  prompt: text().notNull(),
  /** JSON: { headwear, outfit }, or null for initials. */
  avatar: text(),
  model: text(),
  createdAt: integer('created_at').notNull()
});

/** An expert the facilitator hatched for one chat. It goes with the chat (cascade) unless the user makes it permanent. */
export const chatHats = sqliteTable(
  'chat_hats',
  {
    id: text().primaryKey(),
    threadId: text('thread_id').notNull(),
    name: text().notNull(),
    initials: text().notNull(),
    color: integer().notNull(),
    short: text().notNull().default(''),
    prompt: text().notNull(),
    /** JSON: { headwear, outfit }, or null for initials. */
    avatar: text(),
    createdAt: integer('created_at').notNull()
  },
  (table) => [index('chat_hats_thread').on(table.threadId)]
);

/** A saved set of experts: one click in the huddle dialog or one @ in the composer starts it. `hatIds` is a JSON array. */
export const huddleTeams = sqliteTable('huddle_teams', {
  id: text().primaryKey(),
  name: text().notNull(),
  hatIds: text('hat_ids').notNull(),
  createdAt: integer('created_at').notNull()
});

/** The expert the user is talking to in a chat: a message with no @ goes to it while no huddle session runs. */
export const huddleFocus = sqliteTable('huddle_focus', {
  threadId: text('thread_id').primaryKey(),
  hatId: text('hat_id').notNull()
});
