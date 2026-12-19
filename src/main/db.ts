import { splitQuotes } from '../shared/quotes'
import { provisionalTitle } from '../shared/title'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../shared/events'
import type { Attachment } from '../shared/attachments'
import type { ThreadItem, ThreadRow } from '../shared/ipc'

/** Threads and their transcript. Transcript = user messages + agent events, in order. */
export class ThreadStore {
  readonly db: DatabaseSync
  private pending = new Map<string, { type: 'token' | 'thought'; ns: string[]; task?: string; text: string }>() // coalesced token and reasoning runs

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT, model TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_thread ON items(thread_id, id);
    `)
    if (!(this.db.prepare('PRAGMA table_info(threads)').all() as any[]).some((c) => c.name === 'project_id')) this.db.exec('ALTER TABLE threads ADD COLUMN project_id TEXT')
    this.db.exec('PRAGMA foreign_keys = ON')
  }

  list(): ThreadRow[] {
    return this.db
      .prepare('SELECT id, title, workspace, project_id AS projectId, model, updated_at AS updatedAt FROM threads ORDER BY updated_at DESC, rowid DESC')
      .all() as unknown as ThreadRow[]
  }

  create(workspace: string | null, model: string, title = 'New chat', projectId: string | null = null): ThreadRow {
    const now = Date.now()
    const id = randomUUID()
    this.db.prepare('INSERT INTO threads (id, title, workspace, project_id, model, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(id, title, workspace, projectId, model, now, now)
    return { id, title, workspace, projectId, model, updatedAt: now }
  }

  move(id: string, projectId: string | null) {
    this.db.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run(projectId, id)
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

  appendUser(threadId: string, text: string, attachments: Attachment[] = []) {
    this.flush(threadId)
    this.insert(threadId, 'user', attachments.length ? { text, attachments } : { text })
    // First message names the thread.
    const row = this.db.prepare('SELECT title FROM threads WHERE id = ?').get(threadId) as { title: string } | undefined
    if (row?.title === 'New chat') this.rename(threadId, provisionalTitle(text, attachments[0]?.name))
    this.touch(threadId)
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
    return rows.map((r) => (r.kind === 'user' ? { kind: 'user', text: JSON.parse(r.json).text, attachments: JSON.parse(r.json).attachments, at: r.at } : { kind: 'event', event: JSON.parse(r.json) }))
  }

  close() {
    this.flushAll()
    this.db.close()
  }
}
