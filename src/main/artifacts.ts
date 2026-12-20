import type { DatabaseSync } from 'node:sqlite'
import { and, asc, desc, eq, notInArray } from 'drizzle-orm'
import { orm } from './migrations'
import { artifactVersions, artifacts } from './schema'
import type { Artifact, ArtifactKind, ArtifactSummary, ArtifactVersion } from '../shared/ipc'

const KEEP_VERSIONS = 50

/** The first level-1 heading, if any: the document's name follows it as the user or agent edits. */
import { pendingCount } from '../shared/outline'
export const headingOf = (md: string) => md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim()

const toKind = (k: unknown): ArtifactKind => (k === 'flow' || k === 'a2ui' || k === 'html' ? k : 'doc')

const toArtifact = (r: typeof artifacts.$inferSelect): Artifact => ({ id: r.id, kind: toKind(r.kind), title: r.title, markdown: r.markdown, version: r.version, updatedAt: r.updatedAt })

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore {
  private orm
  constructor(db: DatabaseSync) {
    this.orm = orm(db)
  }

  list(threadId: string): ArtifactSummary[] {
    const rows = this.orm.select().from(artifacts).where(eq(artifacts.threadId, threadId)).orderBy(asc(artifacts.id)).all()
    return rows.map((r) => {
      const kind: ArtifactKind = toKind(r.kind)
      return { id: r.id, kind, title: r.title, version: r.version, updatedAt: r.updatedAt, pending: kind === 'doc' ? pendingCount(r.markdown) : 0 }
    })
  }

  /** A document by id, or, with no id, the one touched most recently. */
  get(threadId: string, docId?: number): Artifact | null {
    const q = this.orm.select().from(artifacts)
    const r = docId
      ? q.where(and(eq(artifacts.id, docId), eq(artifacts.threadId, threadId))).get()
      : q.where(eq(artifacts.threadId, threadId)).orderBy(desc(artifacts.updatedAt), desc(artifacts.id)).limit(1).get()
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
    const r = this.orm.insert(artifacts).values({ threadId, title: name, markdown, version: 1, updatedAt: Date.now(), kind }).returning({ id: artifacts.id }).get()
    return this.need(threadId, r.id)
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  write(threadId: string, docId: number | undefined, title: string | undefined, markdown: string, kind?: ArtifactKind): Artifact {
    const cur = this.need(threadId, docId)
    this.snapshot(cur)
    const nextKind = kind ?? cur.kind
    const next = { kind: nextKind, title: title?.trim() || (nextKind === 'doc' ? headingOf(markdown) : undefined) || cur.title, version: cur.version + 1, updatedAt: Date.now() }
    this.orm.update(artifacts).set({ title: next.title, markdown, version: next.version, updatedAt: next.updatedAt, userEdited: 0, kind: next.kind }).where(eq(artifacts.id, cur.id)).run()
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
    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0
    if (fresh) this.snapshot(cur)
    const h = cur.kind === 'doc' ? headingOf(markdown) : undefined
    this.orm.update(artifacts).set({ markdown, title: h ?? cur.title, updatedAt: Date.now(), userEdited: 1 }).where(eq(artifacts.id, cur.id)).run()
  }

  versions(threadId: string, docId: number): ArtifactVersion[] {
    if (!this.get(threadId, docId)) return []
    return this.orm.select({ id: artifactVersions.id, version: artifactVersions.version, title: artifactVersions.title, at: artifactVersions.at }).from(artifactVersions).where(eq(artifactVersions.docId, docId)).orderBy(desc(artifactVersions.id)).all()
  }

  /** Restoring is itself a write, so it can be undone. */
  restore(threadId: string, docId: number, versionId: number): Artifact | null {
    const r = this.orm.select({ title: artifactVersions.title, markdown: artifactVersions.markdown }).from(artifactVersions).where(and(eq(artifactVersions.id, versionId), eq(artifactVersions.docId, docId))).get()
    return r ? this.write(threadId, docId, r.title, r.markdown) : this.get(threadId, docId)
  }

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  copyThread(fromThreadId: string, toThreadId: string): Map<number, number> {
    const docMap = new Map<number, number>()
    const docs = this.orm.select().from(artifacts).where(eq(artifacts.threadId, fromThreadId)).orderBy(asc(artifacts.id)).all()
    if (!docs.length) return docMap
    this.orm.transaction((tx) => {
      for (const { id, ...d } of docs) {
        const newId = tx.insert(artifacts).values({ ...d, threadId: toThreadId }).returning({ id: artifacts.id }).get().id
        docMap.set(id, newId)
        const versions = tx.select().from(artifactVersions).where(eq(artifactVersions.docId, id)).orderBy(asc(artifactVersions.id)).all()
        if (versions.length) tx.insert(artifactVersions).values(versions.map(({ id: _, ...v }) => ({ ...v, docId: newId }))).run()
      }
    })
    return docMap
  }

  private snapshot(a: Artifact) {
    this.orm.insert(artifactVersions).values({ docId: a.id, version: a.version, title: a.title, markdown: a.markdown, at: Date.now() }).run()
    const keep = this.orm.select({ id: artifactVersions.id }).from(artifactVersions).where(eq(artifactVersions.docId, a.id)).orderBy(desc(artifactVersions.id)).limit(KEEP_VERSIONS)
    this.orm.delete(artifactVersions).where(and(eq(artifactVersions.docId, a.id), notInArray(artifactVersions.id, keep))).run()
  }
}
