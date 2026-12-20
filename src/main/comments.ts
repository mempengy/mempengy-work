import type { DatabaseSync } from 'node:sqlite'
import type { Comment } from '../shared/ipc'
import { columnsOf, migrate, type Migration } from './migrations'

/** Step 1 is safe on databases made before versioning. */
const COMMENT_MIGRATIONS: Migration[] = [
  (db) => {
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
    // Comments used to belong to the chat's single document; they move to its first (only) document.
    if (!columnsOf(db, 'comments').includes('doc_id')) {
      db.exec('ALTER TABLE comments ADD COLUMN doc_id INTEGER NOT NULL DEFAULT 0')
      if (columnsOf(db, 'artifacts').includes('id')) db.exec('UPDATE comments SET doc_id = COALESCE((SELECT MIN(a.id) FROM artifacts a WHERE a.thread_id = comments.thread_id), 0)')
    }
  }
]

/** Comment threads on a document. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export class CommentStore {
  constructor(private db: DatabaseSync) {
    migrate(db, 'comments', COMMENT_MIGRATIONS)
  }

  private row = (r: any): Comment => ({ id: r.id, docId: r.doc_id, parentId: r.parent_id, quote: r.quote, body: r.body, author: r.author, resolved: !!r.resolved, createdAt: r.created_at })

  /** Comments of one document, or of the whole chat when docId is omitted. */
  list(threadId: string, docId?: number): Comment[] {
    const rows = (docId
      ? this.db.prepare('SELECT * FROM comments WHERE thread_id = ? AND doc_id = ? ORDER BY id').all(threadId, docId)
      : this.db.prepare('SELECT * FROM comments WHERE thread_id = ? ORDER BY id').all(threadId)) as any[]
    return rows.map(this.row)
  }

  add(threadId: string, docId: number, quote: string, body: string, author: 'user' | 'agent'): Comment {
    const text = body.trim()
    if (!text) throw new Error('A comment needs some text.')
    const r = this.db
      .prepare('INSERT INTO comments (thread_id, doc_id, parent_id, quote, body, author, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)')
      .run(threadId, docId, quote.trim().slice(0, 2000), text, author, Date.now())
    return this.list(threadId).find((c) => c.id === Number(r.lastInsertRowid))!
  }

  reply(threadId: string, parentId: number, body: string, author: 'user' | 'agent'): Comment {
    const text = body.trim()
    if (!text) throw new Error('A reply needs some text.')
    const root = this.db.prepare('SELECT id, doc_id FROM comments WHERE id = ? AND thread_id = ? AND parent_id IS NULL').get(parentId, threadId) as any
    if (!root) throw new Error(`There is no comment thread #${parentId}.`)
    const r = this.db
      .prepare("INSERT INTO comments (thread_id, doc_id, parent_id, quote, body, author, created_at) VALUES (?, ?, ?, '', ?, ?, ?)")
      .run(threadId, root.doc_id, parentId, text, author, Date.now())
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

  /** Copy all comment threads from one conversation to another, remapping document ids via docMap. */
  copyThread(fromThreadId: string, toThreadId: string, docMap: Map<number, number>) {
    const rows = this.db.prepare('SELECT * FROM comments WHERE thread_id = ? ORDER BY id').all(fromThreadId) as any[]
    if (!rows.length) return
    const idMap = new Map<number, number>()
    const ins = this.db.prepare('INSERT INTO comments (thread_id, doc_id, parent_id, quote, body, author, resolved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    this.db.exec('BEGIN')
    try {
      for (const r of rows.filter((x) => x.parent_id === null)) {
        const newDocId = r.doc_id ? (docMap.get(r.doc_id) ?? 0) : 0
        const res = ins.run(toThreadId, newDocId, null, r.quote, r.body, r.author, r.resolved, r.created_at)
        idMap.set(r.id, Number(res.lastInsertRowid))
      }
      for (const r of rows.filter((x) => x.parent_id !== null)) {
        const newParent = idMap.get(r.parent_id)
        if (!newParent) continue
        const newDocId = r.doc_id ? (docMap.get(r.doc_id) ?? 0) : 0
        ins.run(toThreadId, newDocId, newParent, r.quote, r.body, r.author, r.resolved, r.created_at)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  /** Open threads as text for the model, grouped by the document they are on. */
  describeOpen(threadId: string, titles: Map<number, string> = new Map()): string {
    const all = this.list(threadId)
    const open = all.filter((c) => c.parentId === null && !c.resolved)
    if (!open.length) return 'There are no open comments.'
    return open
      .map((t) => {
        const replies = all.filter((c) => c.parentId === t.id).map((c) => `    ${c.author}: ${c.body}`)
        const doc = t.docId ? ` [artifact #${t.docId}${titles.get(t.docId) ? ` "${titles.get(t.docId)}"` : ''}]` : ''
        return `#${t.id}${doc} on "${t.quote}"\n  ${t.author}: ${t.body}${replies.length ? '\n' + replies.join('\n') : ''}`
      })
      .join('\n\n')
  }
}
