import type { DatabaseSync } from 'node:sqlite'
import type { Artifact, ArtifactKind, ArtifactSummary, ArtifactVersion } from '../shared/ipc'

const KEEP_VERSIONS = 50

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */
import { pendingCount } from '../shared/outline'
import { migrate, type Migration } from './migrations'
export const headingOf = (md: string) => md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim()

const toKind = (k: unknown): ArtifactKind => (k === 'flow' || k === 'a2ui' || k === 'html' ? k : 'doc')

const toArtifact = (r: any): Artifact => ({ id: r.id, kind: toKind(r.kind), title: r.title, markdown: r.markdown, version: r.version, updatedAt: r.updated_at })

/** From the first design (one document per chat, keyed by thread) to many documents with their own ids. */
function legacyToMultiDoc(db: DatabaseSync) {
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name)
  const old = cols('artifacts')
  if (!old.length) return
  if (old.includes('id')) {
    if (!old.includes('kind')) db.exec("ALTER TABLE artifacts ADD COLUMN kind TEXT NOT NULL DEFAULT 'doc'")
    return
  }
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('BEGIN')
  try {
    db.exec(`
      ALTER TABLE artifacts RENAME TO artifacts_old;
      CREATE TABLE artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        user_edited INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'doc'
      );
      INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, user_edited)
        SELECT thread_id, title, markdown, version, updated_at, ${old.includes('user_edited') ? 'user_edited' : '0'} FROM artifacts_old;
    `)
    if (cols('artifact_versions').length && !cols('artifact_versions').includes('doc_id')) {
      db.exec(`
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
    db.exec('DROP TABLE artifacts_old')
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

/** Step 1 is safe on databases made before versioning. */
const ARTIFACT_MIGRATIONS: Migration[] = [
  (db) => {
    legacyToMultiDoc(db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        user_edited INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'doc'
      );
      CREATE INDEX IF NOT EXISTS artifacts_thread ON artifacts(thread_id, updated_at);
      CREATE TABLE IF NOT EXISTS artifact_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifact_versions_doc ON artifact_versions(doc_id, id);
    `)
  }
]

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore {
  constructor(private db: DatabaseSync) {
    migrate(db, 'artifacts', ARTIFACT_MIGRATIONS)
  }

  list(threadId: string): ArtifactSummary[] {
    const rows = this.db.prepare('SELECT id, kind, title, version, updated_at, markdown FROM artifacts WHERE thread_id = ? ORDER BY id').all(threadId) as any[]
    return rows.map((r) => {
      const kind: ArtifactKind = toKind(r.kind)
      return { id: r.id, kind, title: r.title, version: r.version, updatedAt: r.updated_at, pending: kind === 'doc' ? pendingCount(r.markdown) : 0 }
    })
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
      throw new Error(`There is no artifact #${docId} in this chat.${names ? ` Existing: ${names}.` : ' Call artifact_create first.'}`)
    }
    if (!all.length) throw new Error('There is no artifact yet. Call artifact_create first.')
    if (all.length > 1) throw new Error(`This chat has several artifacts, so pass artifact_id. Existing: ${names}.`)
    return this.get(threadId, all[0].id)!
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  resolve(threadId: string, docId?: number): Artifact | null {
    return docId || this.list(threadId).length > 0 ? this.need(threadId, docId) : null
  }

  /**
   * Agent create. A title that matches an existing artifact of the same kind (ignoring case) replaces that one, so rewriting
   * does not leave duplicates; a new title or a different kind starts a new artifact.
   */
  create(threadId: string, title: string, markdown: string, kind: ArtifactKind = 'doc'): Artifact {
    const name = title.trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || 'Untitled'
    const same = this.list(threadId).find((d) => d.kind === kind && d.title.toLowerCase() === name.toLowerCase())
    if (same) return this.write(threadId, same.id, same.title, markdown, kind)
    const r = this.db
      .prepare('INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, kind) VALUES (?, ?, ?, 1, ?, ?)')
      .run(threadId, name, markdown, Date.now(), kind)
    return this.need(threadId, Number(r.lastInsertRowid))
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  write(threadId: string, docId: number | undefined, title: string | undefined, markdown: string, kind?: ArtifactKind): Artifact {
    const cur = this.need(threadId, docId)
    this.snapshot(cur)
    const nextKind = kind ?? cur.kind
    const next = { kind: nextKind, title: title?.trim() || (nextKind === 'doc' ? headingOf(markdown) : undefined) || cur.title, version: cur.version + 1, updatedAt: Date.now() }
    this.db
      .prepare('UPDATE artifacts SET title = ?, markdown = ?, version = ?, updated_at = ?, user_edited = 0, kind = ? WHERE id = ?')
      .run(next.title, markdown, next.version, next.updatedAt, next.kind, cur.id)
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
    const h = cur.kind === 'doc' ? headingOf(markdown) : undefined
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

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  copyThread(fromThreadId: string, toThreadId: string): Map<number, number> {
    const docMap = new Map<number, number>()
    const docs = this.db.prepare('SELECT id, title, markdown, version, updated_at, user_edited, kind FROM artifacts WHERE thread_id = ? ORDER BY id').all(fromThreadId) as any[]
    if (!docs.length) return docMap
    const insDoc = this.db.prepare('INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, user_edited, kind) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const selVer = this.db.prepare('SELECT version, title, markdown, at FROM artifact_versions WHERE doc_id = ? ORDER BY id')
    const insVer = this.db.prepare('INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (?, ?, ?, ?, ?)')
    this.db.exec('BEGIN')
    try {
      for (const d of docs) {
        const r = insDoc.run(toThreadId, d.title, d.markdown, d.version, d.updated_at, d.user_edited, d.kind)
        const newId = Number(r.lastInsertRowid)
        docMap.set(d.id, newId)
        for (const v of selVer.all(d.id) as any[]) {
          insVer.run(newId, v.version, v.title, v.markdown, v.at)
        }
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return docMap
  }

  private snapshot(a: Artifact) {
    this.db.prepare('INSERT INTO artifact_versions (doc_id, version, title, markdown, at) VALUES (?, ?, ?, ?, ?)').run(a.id, a.version, a.title, a.markdown, Date.now())
    this.db
      .prepare('DELETE FROM artifact_versions WHERE doc_id = ? AND id NOT IN (SELECT id FROM artifact_versions WHERE doc_id = ? ORDER BY id DESC LIMIT ?)')
      .run(a.id, a.id, KEEP_VERSIONS)
  }
}
