import type { MigrationStep } from './database';

/**
 * Clean fresh-install baseline schema for Mempengy Work.
 * Pre-production: no legacy column adoption or Drizzle migration history required.
 */
export const CORE_SCHEMA_STEPS: readonly MigrationStep[] = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'local',
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'local',
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    folder_path TEXT,
    extra_folders TEXT NOT NULL DEFAULT '[]',
    mode TEXT NOT NULL DEFAULT 'work',
    allowed_commands TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'local',
    title TEXT NOT NULL,
    title_source TEXT,
    kind TEXT,
    workspace TEXT,
    model TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    project_id TEXT,
    parent_thread_id TEXT,
    workspace_id TEXT,
    mode TEXT NOT NULL DEFAULT 'work',
    plan INTEGER NOT NULL DEFAULT 0,
    permission TEXT,
    sandbox INTEGER
  );
  CREATE INDEX IF NOT EXISTS threads_updated ON threads (updated_at);
  CREATE INDEX IF NOT EXISTS threads_owner ON threads (owner_id, updated_at);
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    json TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS items_thread ON items (thread_id, id);
  CREATE TABLE IF NOT EXISTS thread_meta (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    queue TEXT,
    usage TEXT
  );
  CREATE TABLE IF NOT EXISTS chat_modes (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    feature TEXT NOT NULL,
    PRIMARY KEY (thread_id, feature)
  );
  CREATE TABLE IF NOT EXISTS side_chats (
    thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL,
    source_label TEXT NOT NULL,
    quote TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS blobs (
    key TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'local',
    content_type TEXT NOT NULL,
    filename TEXT,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL DEFAULT 'local',
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    markdown TEXT NOT NULL,
    version INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    user_edited INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'doc',
    blob_key TEXT,
    format TEXT,
    actor TEXT NOT NULL DEFAULT 'persona',
    created_at INTEGER,
    author TEXT,
    author_name TEXT,
    editor TEXT,
    editor_name TEXT
  );
  CREATE INDEX IF NOT EXISTS artifacts_thread ON artifacts (thread_id, updated_at);
  CREATE TABLE IF NOT EXISTS artifact_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    markdown TEXT NOT NULL,
    blob_key TEXT,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL DEFAULT 'persona'
  );
  CREATE INDEX IF NOT EXISTS artifact_versions_doc ON artifact_versions (doc_id, id);
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL DEFAULT 'local',
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
    quote TEXT NOT NULL DEFAULT '',
    anchor TEXT,
    original_quote TEXT,
    pin TEXT,
    block_ids TEXT,
    block_text TEXT,
    body TEXT NOT NULL,
    author TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    doc_id INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS comments_thread ON comments (thread_id, id);
  CREATE TABLE IF NOT EXISTS lg_checkpoints (
    thread TEXT NOT NULL,
    ns TEXT NOT NULL,
    id TEXT NOT NULL,
    checkpoint BLOB NOT NULL,
    metadata BLOB NOT NULL,
    parent TEXT,
    PRIMARY KEY (thread, ns, id)
  );
  CREATE TABLE IF NOT EXISTS lg_writes (
    thread TEXT NOT NULL,
    ns TEXT NOT NULL,
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    value BLOB NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (thread, ns, checkpoint_id, task_id, idx)
  );
  CREATE TABLE IF NOT EXISTS token_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL DEFAULT 'local',
    at INTEGER NOT NULL,
    thread_id TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input INTEGER NOT NULL,
    output INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    reported INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS token_usage_at ON token_usage (at);
  CREATE INDEX IF NOT EXISTS token_usage_thread ON token_usage (thread_id);
  CREATE TABLE IF NOT EXISTS doc_blocks (
    id TEXT PRIMARY KEY,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    position TEXT NOT NULL,
    text TEXT NOT NULL,
    tight INTEGER NOT NULL DEFAULT 0,
    changed_in INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS doc_blocks_artifact ON doc_blocks (artifact_id, position);
  CREATE TABLE IF NOT EXISTS doc_block_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version_id INTEGER NOT NULL REFERENCES artifact_versions(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    tight INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS doc_block_versions_version ON doc_block_versions (version_id, position);
  CREATE TABLE IF NOT EXISTS artifact_claim_waits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    part TEXT NOT NULL,
    block_id TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS artifact_claim_waits_place ON artifact_claim_waits (artifact_id, actor, part, block_id);
  CREATE TABLE IF NOT EXISTS artifact_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    part TEXT NOT NULL,
    block_id TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS artifact_claims_block ON artifact_claims (artifact_id, part, block_id)`,
  {
    sqlite: `CREATE VIRTUAL TABLE IF NOT EXISTS artifacts_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS artifacts_fts_ai AFTER INSERT ON artifacts BEGIN
      INSERT INTO artifacts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file', 'office') THEN NEW.markdown ELSE '' END);
    END;
    CREATE TRIGGER IF NOT EXISTS artifacts_fts_au AFTER UPDATE OF title, markdown, kind ON artifacts WHEN (OLD.title IS NOT NEW.title OR OLD.markdown IS NOT NEW.markdown OR OLD.kind IS NOT NEW.kind) BEGIN
      DELETE FROM artifacts_fts WHERE rowid = OLD.id;
      INSERT INTO artifacts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, CASE WHEN NEW.kind IN ('doc', 'file', 'office') THEN NEW.markdown ELSE '' END);
    END;
    CREATE TRIGGER IF NOT EXISTS artifacts_fts_ad AFTER DELETE ON artifacts BEGIN
      DELETE FROM artifacts_fts WHERE rowid = OLD.id;
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items WHEN (NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0)) BEGIN
      INSERT INTO items_fts (rowid, text, thread_id) VALUES (NEW.id, json_extract(NEW.json, '$.text'), NEW.thread_id);
    END;
    CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
      DELETE FROM items_fts WHERE rowid = OLD.id;
    END;
    CREATE INDEX IF NOT EXISTS threads_updated ON threads (updated_at);
    CREATE VIRTUAL TABLE IF NOT EXISTS thread_titles USING fts5(title, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS thread_titles_insert AFTER INSERT ON threads BEGIN
      INSERT INTO thread_titles(rowid, title, thread_id) VALUES (NEW.rowid, NEW.title, NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS thread_titles_delete AFTER DELETE ON threads BEGIN
      DELETE FROM thread_titles WHERE rowid = OLD.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS thread_titles_update AFTER UPDATE OF title ON threads BEGIN
      UPDATE thread_titles SET title = NEW.title WHERE rowid = NEW.rowid;
    END`,
    postgres: `CREATE INDEX IF NOT EXISTS artifacts_fts_idx ON artifacts USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(markdown, '')))`
  }
];
