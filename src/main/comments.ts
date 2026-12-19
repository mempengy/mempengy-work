import type { DatabaseSync } from 'node:sqlite'
import type { Comment } from '../shared/ipc'

/** Comment threads on a thread's artifact. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export class CommentStore {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
        quote TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, author TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comments_thread ON comments(thread_id, id);
    `)
  }

  list(threadId: string): Comment[] {
    const rows = this.db.prepare('SELECT * FROM comments WHERE thread_id = ? ORDER BY id').all(threadId) as any[]
    return rows.map((r) => ({ id: r.id, parentId: r.parent_id, quote: r.quote, body: r.body, author: r.author, resolved: !!r.resolved, createdAt: r.created_at }))
  }

  add(threadId: string, quote: string, body: string, author: 'user' | 'agent'): Comment {
    const text = body.trim()
    if (!text) throw new Error('A comment needs some text.')
    const r = this.db
      .prepare('INSERT INTO comments (thread_id, parent_id, quote, body, author, created_at) VALUES (?, NULL, ?, ?, ?, ?)')
      .run(threadId, quote.trim().slice(0, 2000), text, author, Date.now())
    return this.list(threadId).find((c) => c.id === Number(r.lastInsertRowid))!
  }

  reply(threadId: string, parentId: number, body: string, author: 'user' | 'agent'): Comment {
    const text = body.trim()
    if (!text) throw new Error('A reply needs some text.')
    const root = this.db.prepare('SELECT id FROM comments WHERE id = ? AND thread_id = ? AND parent_id IS NULL').get(parentId, threadId)
    if (!root) throw new Error(`There is no comment thread #${parentId}.`)
    const r = this.db
      .prepare("INSERT INTO comments (thread_id, parent_id, quote, body, author, created_at) VALUES (?, ?, '', ?, ?, ?)")
      .run(threadId, parentId, text, author, Date.now())
    return this.list(threadId).find((c) => c.id === Number(r.lastInsertRowid))!
  }

  resolve(threadId: string, id: number, resolved: boolean) {
    const r = this.db.prepare('UPDATE comments SET resolved = ? WHERE id = ? AND thread_id = ? AND parent_id IS NULL').run(resolved ? 1 : 0, id, threadId)
    if (!r.changes) throw new Error(`There is no comment thread #${id}.`)
  }

  /** Deleting a thread's first comment removes the whole thread (replies cascade). */
  delete(threadId: string, id: number) {
    this.db.prepare('DELETE FROM comments WHERE id = ? AND thread_id = ?').run(id, threadId)
  }

  /** Open threads as text for the model. */
  describeOpen(threadId: string): string {
    const all = this.list(threadId)
    const open = all.filter((c) => c.parentId === null && !c.resolved)
    if (!open.length) return 'There are no open comments.'
    return open
      .map((t) => {
        const replies = all.filter((c) => c.parentId === t.id).map((c) => `    ${c.author}: ${c.body}`)
        return `#${t.id} on "${t.quote}"\n  ${t.author}: ${t.body}${replies.length ? '\n' + replies.join('\n') : ''}`
      })
      .join('\n\n')
  }
}
