/**
 * The huddle's database, one step at a time. A released step is never edited: a change is a new step at the end. The tables match
 * `schema.ts`, which the queries are written against.
 */
export const HUDDLE_STEPS: readonly string[] = [
  `CREATE TABLE huddles (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    budget_tokens INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    summary TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX huddles_thread ON huddles (thread_id);
  CREATE TABLE huddle_members (
    thread_id TEXT PRIMARY KEY NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    hat_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    on_call INTEGER NOT NULL DEFAULT 0,
    assumptions TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_members_huddle ON huddle_members (huddle_id);
  CREATE TABLE huddle_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    "from" TEXT NOT NULL,
    "to" TEXT,
    root_id INTEGER,
    artifact_id INTEGER,
    comment_id INTEGER,
    quote TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_messages_huddle ON huddle_messages (huddle_id);
  CREATE TABLE huddle_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    huddle_id TEXT NOT NULL REFERENCES huddles (id) ON DELETE CASCADE,
    asked_by TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    header TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    recommendation TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    answer TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX huddle_questions_huddle ON huddle_questions (huddle_id, status);
  CREATE TABLE huddle_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    recipient TEXT NOT NULL,
    message_id INTEGER NOT NULL REFERENCES huddle_messages (id) ON DELETE CASCADE,
    delivered INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX huddle_inbox_recipient ON huddle_inbox (recipient, delivered);
  CREATE TABLE hats (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    initials TEXT NOT NULL,
    color INTEGER NOT NULL,
    short TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    avatar TEXT,
    model TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE chat_hats (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    initials TEXT NOT NULL,
    color INTEGER NOT NULL,
    short TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL,
    avatar TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX chat_hats_thread ON chat_hats (thread_id);
  CREATE TABLE huddle_teams (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    hat_ids TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE huddle_focus (
    thread_id TEXT PRIMARY KEY NOT NULL,
    hat_id TEXT NOT NULL
  )`
];
