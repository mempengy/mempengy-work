import type { DatabaseSync } from 'node:sqlite'
import type { Artifact, ArtifactSummary, ArtifactVersion } from '../shared/ipc'

const KEEP_VERSIONS = 50

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */
import { pendingCount } from '../shared/outline'
export const headingOf = (md: string) => md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim()

const toArtifact = (r: any): Artifact => ({ id: r.id, title: r.title, markdown: r.markdown, version: r.version, updatedAt: r.updated_at })

/**
 * The documents of a task. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the task, so one task can never reach another's documents.
 */
export class ArtifactStore {
  constructor(private db: DatabaseSync) {
    this.migrate()
    db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        user_edited INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS artifacts_thread ON artifacts(thread_id, updated_at);
      CREATE TABLE IF NOT EXISTS artifact_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifact_versions_doc ON artifact_versions(doc_id, id);
    `)
  }

  /** From the first design (one document per task, keyed by thread) to many documents with their own ids. */
  private migrate() {
    const cols = (t: string) => (this.db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name)
    const old = cols('artifacts')
    if (!old.length || old.includes('id')) return
    this.db.exec('PRAGMA foreign_keys = OFF')
    this.db.exec('BEGIN')
    try {
      this.db.exec(`
        ALTER TABLE artifacts RENAME TO artifacts_old;
        CREATE TABLE artifacts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          user_edited INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, user_edited)
          SELECT thread_id, title, markdown, version, updated_at, ${old.includes('user_edited') ? 'user_edited' : '0'} FROM artifacts_old;
      `)
      if (cols('artifact_versions').length && !cols('artifact_versions').includes('doc_id')) {
        this.db.exec(`
          ALTER TABLE artifact_versions RENAME TO artifact_versions_old;
          CREATE TABLE artifact_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
            version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, at INTEGER NOT NULL
          );
          INSERT INTO artifact_versions (doc_id, version, title, markdown, at)
            SELECT (SELECT a.id FROM artifacts a WHERE a.thread_id = v.thread_id), v.version, v.title, v.markdown, v.at
            FROM artifact_versions_old v WHERE EXISTS (SELECT 1 FROM artifacts a WHERE a.thread_id = v.thread_id) ORDER BY v.id;
          DROP TABLE artifact_versions_old;
        `)
      }
      this.db.exec('DROP TABLE artifacts_old')
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON')
    }
  }

  list(threadId: string): ArtifactSummary[] {
    const rows = this.db.prepare('SELECT id, title, version, updated_at, markdown FROM artifacts WHERE thread_id = ? ORDER BY id').all(threadId) as any[]
    return rows.map((r) => ({ id: r.id, title: r.title, version: r.version, updatedAt: r.updated_at, pending: pendingCount(r.markdown) }))
  }

  /** A document by id, or, with no id, the one touched most recently. */
  get(threadId: string, docId?: number): Artifact | null {
    const r = docId
      ? this.db.prepare('SELECT * FROM artifacts WHERE id = ? AND thread_id = ?').get(docId, threadId)
      : this.db.prepare('SELECT * FROM artifacts WHERE thread_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1').get(threadId)
    return r ? toArtifact(r) : null
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  private need(threadId: string, docId?: number): Artifact {
    const all = this.list(threadId)
    const names = all.map((d) => `#${d.id} "${d.title}"`).join(', ')
    if (docId) {
      const a = this.get(threadId, docId)
      if (a) return a
      throw new Error(`There is no artifact #${docId} in this task.${names ? ` Existing: ${names}.` : ' Call artifact_create first.'}`)
    }
    if (!all.length) throw new Error('There is no artifact yet. Call artifact_create first.')
    if (all.length > 1) throw new Error(`This task has several artifacts, so pass artifact_id. Existing: ${names}.`)
    return this.get(threadId, all[0].id)!
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  resolve(threadId: string, docId?: number): Artifact | null {
    return docId || this.list(threadId).length > 0 ? this.need(threadId, docId) : null
  }

  /**
   * Agent create. A title that matches an existing document (ignoring case) replaces that one, so rewriting does not
   * leave duplicates; a new title starts a new document.
   */
  create(threadId: string, title: string, markdown: string): Artifact {
    const name = title.trim() || headingOf(markdown) || 'Untitled'
    const same = this.list(threadId).find((d) => d.title.toLowerCase() === name.toLowerCase())
    if (same) return this.write(threadId, same.id, same.title, markdown)
    const r = this.db
      .prepare('INSERT INTO artifacts (thread_id, title, markdown, version, updated_at) VALUES (?, ?, ?, 1, ?)')
      .run(threadId, name, markdown, Date.now())
    return this.need(threadId, Number(r.lastInsertRowid))
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  write(threadId: string, docId: number | undefined, title: string | undefined, markdown: string): Artifact {
    const cur = this.need(threadId, docId)
    this.snapshot(cur)
    const next = { title: title?.trim() || headingOf(markdown) || cur.title, version: cur.version + 1, updatedAt: Date.now() }
    this.db
      .prepare('UPDATE artifacts SET title = ?, markdown = ?, version = ?, updated_at = ?, user_edited = 0 WHERE id = ?')
      .run(next.title, markdown, next.version, next.updatedAt, cur.id)
    return { ...cur, ...next, markdown }
  }

  /** Agent edit: replace one exact occurrence. Throws a message the model can act on. */
  edit(threadId: string, docId: number | undefined, oldText: string, newText: string): Artifact {
    const cur = this.need(threadId, docId)
    if (!oldText) throw new Error('old_text must not be empty.')
    const n = cur.markdown.split(oldText).length - 1
    if (n === 0) throw new Error('old_text was not found. Call artifact_read and copy the text exactly.')
    if (n > 1) throw new Error(`old_text matches ${n} places. Include more surrounding text so it is unique.`)
    return this.write(threadId, cur.id, undefined, cur.markdown.replace(oldText, () => newText))
  }

  /** User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the history. */
  save(threadId: string, docId: number, markdown: string) {
    const cur = this.get(threadId, docId)
    if (!cur) return
    const fresh = (this.db.prepare('SELECT user_edited FROM artifacts WHERE id = ?').get(cur.id) as any).user_edited === 0
    if (fresh) this.snapshot(cur)
    const h = headingOf(markdown)
    this.db.prepare('UPDATE artifacts SET markdown = ?, title = COALESCE(?, title), updated_at = ?, user_edited = 1 WHERE id = ?').run(markdown, h ?? null, Date.now(), cur.id)
  }

  versions(threadId: string, docId: number): ArtifactVersion[] {
    if (!this.get(threadId, docId)) return []
    const rows = this.db.prepare('SELECT id, version, title, at FROM artifact_versions WHERE doc_id = ? ORDER BY id DESC').all(docId) as any[]
    return rows.map((r) => ({ id: r.id, version: r.version, title: r.title, at: r.at }))
  }

  /** Restoring is itself a write, so it can be undone. */
  restore(threadId: string, docId: number, versionId: number): Artifact | null {
    const r = this.db.prepare('SELECT title, markdown FROM artifact_versions WHERE id = ? AND doc_id = ?').get(versionId, docId) as any
    return r ? this.write(threadId, docId, r.title, r.markdown) : this.get(threadId, docId)
  }

  private snapshot(a: Artifact) {
    this.db.prepare('INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (?, ?, ?, ?, ?)').run(a.id, a.version, a.title, a.markdown, Date.now())
    this.db
      .prepare('DELETE FROM artifact_versions WHERE doc_id = ? AND id NOT IN (SELECT id FROM artifact_versions WHERE doc_id = ? ORDER BY id DESC LIMIT ?)')
      .run(a.id, a.id, KEEP_VERSIONS)
  }
}
