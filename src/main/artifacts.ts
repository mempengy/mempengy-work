import type { DatabaseSync } from 'node:sqlite'
import type { Artifact, ArtifactVersion } from '../shared/ipc'

const KEEP_VERSIONS = 50

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */
export const headingOf = (md: string) => md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim()

/**
 * One artifact (a markdown document) per thread. The agent writes it through tools; the user edits it in BlockNote
 * and the editor saves back as markdown. Each agent write first stores the previous text as a version.
 */
export class ArtifactStore {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL, markdown TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS artifact_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS artifact_versions_thread ON artifact_versions(thread_id, id);
    `)
    // 1 once the user has edited since the last agent write; the first such edit snapshots the agent's text.
    if (!(db.prepare('PRAGMA table_info(artifacts)').all() as any[]).some((c) => c.name === 'user_edited')) db.exec('ALTER TABLE artifacts ADD COLUMN user_edited INTEGER NOT NULL DEFAULT 0')
  }

  get(threadId: string): Artifact | null {
    const r = this.db.prepare('SELECT title, markdown, version, updated_at FROM artifacts WHERE thread_id = ?').get(threadId) as any
    return r ? { title: r.title, markdown: r.markdown, version: r.version, updatedAt: r.updated_at } : null
  }

  /** Agent write: replaces the whole document (creating it if needed) and records the old text as a version. */
  write(threadId: string, title: string | undefined, markdown: string): Artifact {
    const cur = this.get(threadId)
    if (cur) this.snapshot(threadId, cur)
    const next = { title: title?.trim() || headingOf(markdown) || cur?.title || 'Untitled', markdown, version: (cur?.version ?? 0) + 1, updatedAt: Date.now() }
    this.db
      .prepare(
        `INSERT INTO artifacts (thread_id, title, markdown, version, updated_at, user_edited) VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, markdown = excluded.markdown, version = excluded.version, updated_at = excluded.updated_at, user_edited = 0`
      )
      .run(threadId, next.title, next.markdown, next.version, next.updatedAt)
    return next
  }

  /** Agent edit: replace one exact occurrence. Throws a message the model can act on. */
  edit(threadId: string, oldText: string, newText: string): Artifact {
    const cur = this.get(threadId)
    if (!cur) throw new Error('There is no artifact yet. Call artifact_create first.')
    if (!oldText) throw new Error('old_text must not be empty.')
    const n = cur.markdown.split(oldText).length - 1
    if (n === 0) throw new Error('old_text was not found. Call artifact_read and copy the text exactly.')
    if (n > 1) throw new Error(`old_text matches ${n} places. Include more surrounding text so it is unique.`)
    return this.write(threadId, undefined, cur.markdown.replace(oldText, () => newText))
  }

  /** User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the history. */
  save(threadId: string, markdown: string) {
    const cur = this.get(threadId)
    if (!cur) return
    const fresh = (this.db.prepare('SELECT user_edited FROM artifacts WHERE thread_id = ?').get(threadId) as any).user_edited === 0
    if (fresh) this.snapshot(threadId, cur)
    this.db.prepare('UPDATE artifacts SET user_edited = 1 WHERE thread_id = ?').run(threadId)
    const h = headingOf(markdown)
    this.db.prepare('UPDATE artifacts SET markdown = ?, title = COALESCE(?, title), updated_at = ? WHERE thread_id = ?').run(markdown, h ?? null, Date.now(), threadId)
  }

  versions(threadId: string): ArtifactVersion[] {
    const rows = this.db.prepare('SELECT id, version, title, at FROM artifact_versions WHERE thread_id = ? ORDER BY id DESC').all(threadId) as any[]
    return rows.map((r) => ({ id: r.id, version: r.version, title: r.title, at: r.at }))
  }

  /** Restoring is itself a write, so it can be undone. */
  restore(threadId: string, versionId: number): Artifact | null {
    const r = this.db.prepare('SELECT title, markdown FROM artifact_versions WHERE id = ? AND thread_id = ?').get(versionId, threadId) as any
    return r ? this.write(threadId, r.title, r.markdown) : this.get(threadId)
  }

  private snapshot(threadId: string, a: Artifact) {
    this.db.prepare('INSERT INTO artifact_versions (thread_id, version, title, markdown, at) VALUES (?, ?, ?, ?, ?)').run(threadId, a.version, a.title, a.markdown, Date.now())
    this.db
      .prepare('DELETE FROM artifact_versions WHERE thread_id = ? AND id NOT IN (SELECT id FROM artifact_versions WHERE thread_id = ? ORDER BY id DESC LIMIT ?)')
      .run(threadId, threadId, KEEP_VERSIONS)
  }
}
