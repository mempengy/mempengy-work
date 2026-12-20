import { splitQuotes } from '../shared/quotes'
import { provisionalTitle } from '../shared/title'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../shared/events'
import type { Attachment } from '../shared/attachments'
import type { Queue } from '../shared/queue'
import { HIT_END, HIT_START } from '../shared/search'
import type { ContentHit, SideChatInfo, SideChatSource, ThreadItem, ThreadRow } from '../shared/ipc'
import { addColumn, migrate, type Migration } from './migrations'

/** The tables of a chat and its transcript. Step 1 is safe on databases made before versioning. */
const THREAD_MIGRATIONS: Migration[] = [
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_thread ON items(thread_id, id);
      CREATE TABLE IF NOT EXISTS thread_meta (
        thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        queue TEXT,
        usage TEXT
      );
      CREATE TABLE IF NOT EXISTS side_chats (
        thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        source_type TEXT NOT NULL,
        source_label TEXT NOT NULL,
        quote TEXT NOT NULL
      );
    `)
    addColumn(db, 'threads', 'project_id', 'TEXT')
    addColumn(db, 'threads', 'parent_thread_id', 'TEXT')
    addColumn(db, 'threads', 'workspace_id', 'TEXT')
  },
  // Full-text index of what people say and what the agent answers (not tool calls or reasoning). The row id is the item id.
  (db) => {
    const indexed = `(NEW.kind = 'user' OR (NEW.kind = 'event' AND json_extract(NEW.json, '$.type') = 'token' AND json_array_length(json_extract(NEW.json, '$.ns')) = 0))`
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(text, thread_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
      CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items WHEN ${indexed} BEGIN
        INSERT INTO items_fts (rowid, text, thread_id) VALUES (NEW.id, json_extract(NEW.json, '$.text'), NEW.thread_id);
      END;
      CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
        DELETE FROM items_fts WHERE rowid = OLD.id;
      END;
      INSERT INTO items_fts (rowid, text, thread_id)
        SELECT id, json_extract(json, '$.text'), thread_id FROM items AS NEW WHERE ${indexed} AND json_extract(NEW.json, '$.text') IS NOT NULL;
    `)
  }
]

/** Threads and their transcript. Transcript = user messages + agent events, in order. */
export class ThreadStore {
  readonly db: DatabaseSync
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string }>() // coalesced token and reasoning runs

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    migrate(this.db, 'threads', THREAD_MIGRATIONS)
    this.db.exec('PRAGMA foreign_keys = ON')
  }

  /**
   * Chats whose log says a run started and never ended: the app quit or crashed mid-run. A run that stopped to ask the user
   * ends with `run_end` too (reason "interrupted"), so those are not listed.
   */
  orphanedRuns(): string[] {
    const rows = this.db
      .prepare(
        `SELECT thread_id FROM items i
         WHERE kind = 'event' AND json_extract(json, '$.type') = 'run_start'
           AND id = (SELECT MAX(j.id) FROM items j WHERE j.thread_id = i.thread_id AND j.kind = 'event' AND json_extract(j.json, '$.type') IN ('run_start', 'run_end'))`
      )
      .all() as { thread_id: string }[]
    return rows.map((r) => r.thread_id)
  }

  /** What a chat remembers beside its transcript: messages waiting to be sent, and the last context usage. */
  meta(threadId: string): { queue?: Queue; usage?: { input: number; limit: number } } {
    const r = this.db.prepare('SELECT queue, usage FROM thread_meta WHERE thread_id = ?').get(threadId) as { queue: string | null; usage: string | null } | undefined
    return { queue: r?.queue ? JSON.parse(r.queue) : undefined, usage: r?.usage ? JSON.parse(r.usage) : undefined }
  }

  /** An empty queue is not stored. */
  setQueue(threadId: string, queue: Queue) {
    this.setMeta(threadId, 'queue', queue.items.length || queue.paused ? JSON.stringify(queue) : null)
  }

  setUsage(threadId: string, usage: { input: number; limit: number } | null) {
    this.setMeta(threadId, 'usage', usage ? JSON.stringify(usage) : null)
  }

  private setMeta(threadId: string, column: 'queue' | 'usage', value: string | null) {
    this.db.prepare(`INSERT INTO thread_meta (thread_id, ${column}) VALUES (?, ?) ON CONFLICT(thread_id) DO UPDATE SET ${column} = excluded.${column}`).run(threadId, value)
  }

  list(): ThreadRow[] {
    return this.db
      .prepare(`SELECT id, title, workspace, workspace_id AS workspaceId, project_id AS projectId, parent_thread_id AS parentId, model, updated_at AS updatedAt
        FROM threads WHERE NOT EXISTS (SELECT 1 FROM side_chats WHERE side_chats.thread_id = threads.id)
        ORDER BY updated_at DESC, rowid DESC`)
      .all() as unknown as ThreadRow[]
  }

  /** Chats whose messages match `query`, best first, one hit per chat. Words match by prefix, so results follow the typing. */
  search(query: string, limit = 20): ContentHit[] {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    if (!words.length) return []
    this.flushAll()
    const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ')
    const rows = this.db
      .prepare(
        `SELECT f.thread_id AS threadId, snippet(items_fts, 0, '${HIT_START}', '${HIT_END}', '…', 14) AS snippet
         FROM items_fts f JOIN threads t ON t.id = f.thread_id
         WHERE items_fts MATCH ? AND NOT EXISTS (SELECT 1 FROM side_chats WHERE side_chats.thread_id = t.id)
         ORDER BY rank LIMIT ?`
      )
      .all(match, limit * 5) as unknown as ContentHit[]
    const seen = new Set<string>()
    return rows.filter((r) => !seen.has(r.threadId) && !!seen.add(r.threadId)).slice(0, limit)
  }

  /** Side chats have their own transcript/checkpoint, but share chat-owned resources with their parent. */
  resourceThreadId(threadId: string): string {
    let current = threadId
    const seen = new Set<string>()
    while (!seen.has(current)) {
      seen.add(current)
      const row = this.db.prepare(`
        SELECT t.parent_thread_id AS parentId
        FROM side_chats s JOIN threads t ON t.id = s.thread_id
        WHERE s.thread_id = ?
      `).get(current) as { parentId: string | null } | undefined
      if (!row?.parentId) break
      current = row.parentId
    }
    return current
  }

  get(id: string): ThreadRow | null {
    return (
      (this.db
        .prepare('SELECT id, title, workspace, workspace_id AS workspaceId, project_id AS projectId, parent_thread_id AS parentId, model, updated_at AS updatedAt FROM threads WHERE id = ?')
        .get(id) as unknown as ThreadRow | undefined) ?? null
    )
  }

  create(workspace: string | null, model: string, title = 'New chat', projectId: string | null = null, parentId: string | null = null, workspaceId: string | null = null): ThreadRow {
    const now = Date.now()
    const id = randomUUID()
    this.db.prepare('INSERT INTO threads (id, title, workspace, workspace_id, project_id, parent_thread_id, model, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, title, workspace, workspaceId, projectId, parentId, model, now, now)
    return { id, title, workspace, workspaceId, projectId, parentId, model, updatedAt: now }
  }

  move(id: string, projectId: string | null) {
    if (projectId) this.db.prepare('UPDATE threads SET project_id = ?, workspace_id = (SELECT workspace_id FROM projects WHERE id = ?) WHERE id = ?').run(projectId, projectId, id)
    else this.db.prepare('UPDATE threads SET project_id = NULL WHERE id = ?').run(id)
  }

  moveWorkspace(id: string, workspaceId: string | null) {
    this.db.prepare('UPDATE threads SET workspace_id = ?, project_id = NULL WHERE id = ?').run(workspaceId, id)
  }

  setModel(id: string, model: string) {
    this.db.prepare('UPDATE threads SET model = ? WHERE id = ?').run(model, id)
  }

  /**
   * The first message, if the thread still carries the title made from it. A thread the user renamed, or that already has
   * a written title, returns null, so a generated title never overwrites a chosen one.
   */
  untitled(id: string): { text: string } | null {
    const first = this.db.prepare("SELECT json FROM items WHERE thread_id = ? AND kind = 'user' ORDER BY id LIMIT 1").get(id) as { json: string } | undefined
    const row = this.db.prepare('SELECT title FROM threads WHERE id = ?').get(id) as { title: string } | undefined
    if (!first || !row) return null
    const j = JSON.parse(first.json) as { text: string; attachments?: { name: string }[] }
    return row.title === provisionalTitle(j.text, j.attachments?.[0]?.name) ? { text: j.text } : null
  }

  /** Set a generated title, but only while the thread still has its provisional one. */
  setGeneratedTitle(id: string, title: string): boolean {
    if (!this.untitled(id)) return false
    this.rename(id, title)
    return true
  }

  rename(id: string, title: string) {
    this.db.prepare('UPDATE threads SET title = ? WHERE id = ?').run(title.trim() || 'Untitled', id)
  }

  delete(id: string) {
    this.pending.delete(id)
    this.db.prepare('DELETE FROM threads WHERE id = ?').run(id)
  }

  private touch(id: string) {
    this.db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(Date.now(), id)
  }

  appendUser(threadId: string, text: string, attachments: Attachment[] = [], checkpointId?: string | null) {
    this.flush(threadId)
    const payload: { text: string; attachments?: Attachment[]; checkpointId?: string | null } = { text }
    if (attachments.length) payload.attachments = attachments
    if (checkpointId !== undefined) payload.checkpointId = checkpointId
    this.insert(threadId, 'user', payload)
    // First message names the thread.
    const row = this.db.prepare('SELECT title FROM threads WHERE id = ?').get(threadId) as { title: string } | undefined
    if (row?.title === 'New chat') this.rename(threadId, provisionalTitle(text, attachments[0]?.name))
    this.touch(threadId)
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  userRow(threadId: string, userIndex: number): { id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null {
    this.flush(threadId)
    if (userIndex < 0) return null
    const row = this.db.prepare("SELECT id, json FROM items WHERE thread_id = ? AND kind = 'user' ORDER BY id LIMIT 1 OFFSET ?").get(threadId, userIndex) as { id: number; json: string } | undefined
    if (!row) return null
    const j = JSON.parse(row.json) as { text: string; attachments?: Attachment[]; checkpointId?: string | null }
    return { id: row.id, text: j.text, attachments: j.attachments, checkpointId: j.checkpointId }
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  truncateFromItem(threadId: string, itemId: number) {
    this.pending.delete(threadId)
    this.db.prepare('DELETE FROM items WHERE thread_id = ? AND id >= ?').run(threadId, itemId)
    this.touch(threadId)
  }

  /**
   * Create a new thread containing a copy of `sourceId`'s transcript (either strictly before `beforeItemId`,
   * or the entire transcript when `beforeItemId` is omitted).
   */
  clone(sourceId: string, beforeItemId?: number, title?: string, copyTranscript = true): ThreadRow {
    this.flush(sourceId)
    const src = this.get(sourceId)
    if (!src) throw new Error('Conversation not found.')
    const forkTitle = title ?? (src.title.endsWith(' (fork)') ? src.title : `${src.title} (fork)`)
    const row = this.create(src.workspace, src.model, forkTitle, src.projectId, sourceId, src.workspaceId)
    const items = !copyTranscript ? [] : (
      beforeItemId !== undefined
        ? this.db.prepare('SELECT kind, json, at FROM items WHERE thread_id = ? AND id < ? ORDER BY id').all(sourceId, beforeItemId)
        : this.db.prepare('SELECT kind, json, at FROM items WHERE thread_id = ? ORDER BY id').all(sourceId)
    ) as { kind: string; json: string; at: number }[]
    const ins = this.db.prepare('INSERT INTO items (thread_id, kind, json, at) VALUES (?,?,?,?)')
    this.db.exec('BEGIN')
    try {
      for (const it of items) ins.run(row.id, it.kind, it.json, it.at)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return row
  }

  markSideChat(threadId: string, source: SideChatSource) {
    this.db.prepare('INSERT INTO side_chats (thread_id, source_type, source_label, quote) VALUES (?,?,?,?)').run(threadId, source.type, source.label, source.quote)
  }

  /** Side chats start with a source-based label; a generated title may replace it once. */
  sideChatTitlePending(threadId: string): boolean {
    const row = this.db.prepare(`
      SELECT t.title, s.source_label AS sourceLabel
      FROM side_chats s JOIN threads t ON t.id = s.thread_id
      WHERE s.thread_id = ?
    `).get(threadId) as { title: string; sourceLabel: string } | undefined
    return !!row && row.title === `Side chat · ${row.sourceLabel.slice(0, 42)}`
  }

  setSideChatTitle(threadId: string, title: string): boolean {
    if (!title.trim() || !this.sideChatTitlePending(threadId)) return false
    const changed = this.db.prepare('UPDATE threads SET title = ?, updated_at = ? WHERE id = ?').run(title.trim(), Date.now(), threadId)
    return changed.changes > 0
  }

  sideChats(parentId: string): SideChatInfo[] {
    const rows = this.db.prepare(`
      SELECT t.id, t.title, t.workspace, t.workspace_id AS workspaceId, t.project_id AS projectId,
             t.parent_thread_id AS parentId, t.model, t.updated_at AS updatedAt,
             s.source_type AS sourceType, s.source_label AS sourceLabel, s.quote
      FROM side_chats s JOIN threads t ON t.id = s.thread_id
      WHERE t.parent_thread_id = ? ORDER BY t.updated_at DESC, t.rowid DESC
    `).all(parentId) as unknown as (ThreadRow & { sourceType: SideChatSource['type']; sourceLabel: string; quote: string })[]
    return rows.map(({ sourceType, sourceLabel, quote, ...thread }) => ({ thread, source: { type: sourceType, label: sourceLabel, quote } }))
  }

  appendEvent(threadId: string, e: AgentEvent) {
    if (e.type === 'token' || e.type === 'thought') {
      const p = this.pending.get(threadId)
      if (p && p.type === e.type && p.ns.join('/') === e.ns.join('/') && p.task === e.task) p.text += e.text
      else {
        this.flush(threadId)
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text })
      }
      return
    }
    this.flush(threadId)
    this.insert(threadId, 'event', e)
    this.touch(threadId)
  }

  private flush(threadId: string) {
    const p = this.pending.get(threadId)
    if (!p) return
    this.pending.delete(threadId)
    this.insert(threadId, 'event', { type: p.type, ns: p.ns, ...(p.task ? { task: p.task } : {}), text: p.text } satisfies AgentEvent)
  }

  flushAll() {
    for (const id of [...this.pending.keys()]) this.flush(id)
  }

  private insert(threadId: string, kind: string, payload: unknown) {
    this.db.prepare('INSERT INTO items (thread_id, kind, json, at) VALUES (?,?,?,?)').run(threadId, kind, JSON.stringify(payload), Date.now())
  }

  load(threadId: string): ThreadItem[] {
    this.flush(threadId)
    const rows = this.db.prepare('SELECT kind, json, at FROM items WHERE thread_id = ? ORDER BY id').all(threadId) as { kind: string; json: string; at: number }[]
    return rows.map((r) => (r.kind === 'user' ? { kind: 'user', text: JSON.parse(r.json).text, attachments: JSON.parse(r.json).attachments, at: r.at } : { kind: 'event', event: JSON.parse(r.json), at: r.at }))
  }

  close() {
    this.flushAll()
    this.db.close()
  }
}
