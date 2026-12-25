import type { CursorBlock } from '../shared/cursor-block';
import type { AnchorFollower } from './anchor-follow';
import { CursorHolds } from './cursor-hold';
import { DocBlockStore } from './doc-blocks';
import type { Identified } from '../shared/block-ids';
import type { DatabaseSync } from 'node:sqlite';
import { and, asc, desc, eq, notInArray, sql } from 'drizzle-orm';
import { listed } from './db';
import { toMatch } from './fts';
import { orm } from './migrations';
import { artifactVersions, artifacts } from './schema';
import type { Artifact, ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion, FileFormat } from '../shared/ipc';
import type { ThreadMode } from '../shared/events';
import { HIT_END, HIT_START } from '../shared/search';
import { toActor, type Actor } from '../shared/actor';
import { pendingCount } from '../shared/outline';
import {
  authorship,
  type ArtifactLocks,
  type People,
  type WriteOpts,
  KEEP_VERSIONS,
  KEEP_FILE_VERSIONS,
  toKind,
  toFormat,
  toArtifact,
  META,
  toBytes
} from './artifact-rows';

/** Reading the documents of a chat, and keeping their history. */
/** The blocks of a document before a change and after it. */
export interface ChangedBlocks {
  before: Identified[];
  after: Identified[];
}

export class ArtifactReader {
  protected orm;

  /** Set by the app: told after each change to a chat's documents or files, with the chat, the artifact, its new version and who changed it. */
  onChange?: (threadId: string, artifactId: number, version: number, actor: Actor) => void;

  /** Set by the app: the parts agents hold. Without it nothing is held. */
  locks?: ArtifactLocks;

  /** Set by the app: who else than the user and the persona can be an author. */
  people?: People;

  /** Set by the app: keeps a file's comments on the places they point at. */
  anchors?: AnchorFollower;

  /** Called before a deck is written with `after`. The comments are moved once the write is through. */
  protected followAnchors(threadId: string, file: { id: number; format?: FileFormat }, after: Uint8Array) {
    const before = this.anchors && file.format && this.anchors.canFollow(file.format) ? this.getBytes(threadId, file.id) : null;
    if (before && file.format) {
      this.anchors?.follow({ threadId, docId: file.id, format: file.format, before, after });
    }
  }

  /** The block of each document the user is typing in. */
  protected readonly cursors: CursorHolds;

  /** The blocks of documents: their only stored form. `artifacts.markdown` of a document is what they render to, kept for search and reading, and never read back into blocks. */
  protected readonly blocks: DocBlockStore;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.orm = orm(db);
    this.cursors = new CursorHolds(now);
    this.blocks = new DocBlockStore(db);
  }

  /** An agent's change is refused when it touches the block being typed in, or what another agent holds. The user's never is. */
  protected assertFree(current: Artifact, after: string, { actor = 'persona' }: WriteOpts, change: { isRename?: boolean; blocks?: ChangedBlocks } = {}) {
    if (actor === 'user') {
      return;
    }

    // A document's change says which blocks it goes from and to; the other kinds have no blocks.
    const named = change.blocks ?? { before: [], after: [] };
    this.cursors.assertFree(current.id, named.before, named.after);
    this.locks?.assertFree({ artifactId: current.id, actor, before: current.markdown, after, blocks: named, isRename: change.isRename });
  }

  /** Where the user's cursor is in a document, so that an agent leaves that block alone; null when it has left. */
  holdCursor(threadId: string, docId: number, cursor: CursorBlock | null) {
    const current = this.get(threadId, docId);
    if (current?.kind === 'doc') {
      this.cursors.set(docId, cursor, this.blocks.list(docId));
    }
  }

  /** Every written document of every chat, for a copy the user can read. */
  allDocuments(): { id: number; title: string; markdown: string }[] {
    return this.orm
      .select({ id: artifacts.id, title: artifacts.title, markdown: artifacts.markdown })
      .from(artifacts)
      .where(eq(artifacts.kind, 'doc'))
      .orderBy(asc(artifacts.id))
      .all();
  }

  /** Artifacts of the mode's chats that match `query`, a match in the title ahead of one in the text. Hidden chats are left out. */
  search(query: string, mode: ThreadMode, limit = 8): ArtifactHit[] {
    const match = toMatch(query);
    if (!match) {
      return [];
    }

    // artifacts_fts is a virtual table that the schema does not describe, so this one stays SQL.
    const rows = this.orm.all<{ threadId: string; id: number; kind: string; format: string | null; title: string; snippet: string }>(sql`
      SELECT a.thread_id AS threadId, a.id, a.kind, a.format, a.title, snippet(artifacts_fts, 1, ${HIT_START}, ${HIT_END}, '…', 14) AS snippet
      FROM artifacts_fts f JOIN artifacts a ON a.id = f.rowid JOIN threads t ON t.id = a.thread_id
      WHERE artifacts_fts MATCH ${match} AND coalesce(t.mode, 'work') = ${mode} AND ${listed(sql`t.kind`)}
      ORDER BY bm25(artifacts_fts, 10.0, 1.0), a.updated_at DESC LIMIT ${limit}`);

    return rows.map((row) => {
      const kind = toKind(row.kind);

      return {
        threadId: row.threadId,
        id: row.id,
        kind,
        title: row.title,
        ...(kind === 'file' ? { format: toFormat(row.format) } : {}),
        // Heading marks are noise in a one-line snippet.
        ...(row.snippet?.includes(HIT_START) ? { snippet: row.snippet.replace(/^#{1,6} /gm, '') } : {})
      };
    });
  }

  list(threadId: string): ArtifactSummary[] {
    const rows = this.orm
      .select({
        id: artifacts.id,
        kind: artifacts.kind,
        format: artifacts.format,
        title: artifacts.title,
        markdown: artifacts.markdown,
        version: artifacts.version,
        updatedAt: artifacts.updatedAt,
        actor: artifacts.actor,
        createdAt: artifacts.createdAt,
        author: artifacts.author,
        authorName: artifacts.authorName,
        editor: artifacts.editor,
        editorName: artifacts.editorName
      })
      .from(artifacts)
      .where(eq(artifacts.threadId, threadId))
      .orderBy(asc(artifacts.id))
      .all();

    return rows.map((row) => {
      const kind: ArtifactKind = toKind(row.kind);

      return {
        id: row.id,
        kind,
        title: row.title,
        version: row.version,
        updatedAt: row.updatedAt,
        actor: toActor(row.actor),
        ...authorship(row),
        ...(kind === 'file' ? { format: toFormat(row.format) } : {}),
        pending: kind === 'doc' ? pendingCount(row.markdown) : 0
      };
    });
  }

  /** A document by id, or, with no id, the one touched most recently. */
  get(threadId: string, docId?: number): Artifact | null {
    const query = this.orm.select(META).from(artifacts);
    const row = docId
      ? query.where(and(eq(artifacts.id, docId), eq(artifacts.threadId, threadId))).get()
      : query.where(eq(artifacts.threadId, threadId)).orderBy(desc(artifacts.updatedAt), desc(artifacts.id)).limit(1).get();

    if (!row) {
      return null;
    }

    const artifact = toArtifact(row);
    if (artifact.kind !== 'doc') {
      return artifact;
    }

    return { ...artifact, blocks: this.blocks.list(artifact.id).map(({ id, text, tight }) => ({ id, text, tight })) };
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  protected need(threadId: string, docId?: number): Artifact {
    const all = this.list(threadId);
    const names = all.map((document) => `#${document.id} "${document.title}"`).join(', ');
    if (docId) {
      const artifact = this.get(threadId, docId);
      if (artifact) {
        return artifact;
      }

      throw new Error(`There is no artifact #${docId} in this chat.${names ? ` Existing: ${names}.` : ' Call artifact_create first.'}`);
    }

    if (!all.length) {
      throw new Error('There is no artifact yet. Call artifact_create first.');
    }

    if (all.length > 1) {
      throw new Error(`This chat has several artifacts, so pass artifact_id. Existing: ${names}.`);
    }

    return this.get(threadId, all[0].id)!;
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  resolve(threadId: string, docId?: number): Artifact | null {
    return docId || this.list(threadId).length > 0 ? this.need(threadId, docId) : null;
  }

  /** `base`, or `base 2`, `base 3`… when a file of that kind already has the name, since a create with an existing title would replace it. */
  freeTitle(threadId: string, base: string, kind: ArtifactKind, format?: FileFormat): string {
    const taken = new Set(
      this.list(threadId)
        .filter((document) => document.kind === kind && document.format === format)
        .map((document) => document.title.toLowerCase())
    );
    let suffixNumber = 1;
    let name = base;
    while (taken.has(name.toLowerCase())) {
      name = `${base} ${++suffixNumber}`;
    }

    return name;
  }

  /** The file of an Office artifact, or of one of its saved versions. Null for other kinds or an id that is not this chat's. */
  getBytes(threadId: string, docId: number, versionId?: number): Uint8Array | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind !== 'file') {
      return null;
    }

    if (versionId) {
      return toBytes(
        this.orm
          .select({ bytes: artifactVersions.bytes })
          .from(artifactVersions)
          .where(and(eq(artifactVersions.id, versionId), eq(artifactVersions.docId, docId)))
          .get()?.bytes
      );
    }

    return toBytes(this.orm.select({ bytes: artifacts.bytes }).from(artifacts).where(eq(artifacts.id, docId)).get()?.bytes);
  }

  versions(threadId: string, docId: number): ArtifactVersion[] {
    if (!this.get(threadId, docId)) {
      return [];
    }

    return this.orm
      .select({
        id: artifactVersions.id,
        version: artifactVersions.version,
        title: artifactVersions.title,
        at: artifactVersions.at,
        actor: artifactVersions.actor
      })
      .from(artifactVersions)
      .where(eq(artifactVersions.docId, docId))
      .orderBy(desc(artifactVersions.id))
      .all()
      .map((version) => ({ ...version, actor: toActor(version.actor) }));
  }

  /** The blocks of a document with their IDs, for an agent that changes them by ID. */
  listBlocks(threadId: string, docId?: number): { id: string; text: string; tight: boolean }[] {
    const artifact = this.need(threadId, docId);

    return this.blocks.list(artifact.id).map(({ id, text, tight }) => ({ id, text, tight }));
  }

  protected snapshot(artifact: Artifact) {
    const bytes =
      artifact.kind === 'file' ? (this.orm.select({ bytes: artifacts.bytes }).from(artifacts).where(eq(artifacts.id, artifact.id)).get()?.bytes ?? null) : null;
    const saved = this.orm
      .insert(artifactVersions)
      .values({
        docId: artifact.id,
        version: artifact.version,
        title: artifact.title,
        markdown: artifact.markdown,
        bytes,
        at: Date.now(),
        actor: artifact.actor
      })
      .returning({ id: artifactVersions.id })
      .get();
    if (artifact.kind === 'doc') {
      this.blocks.snapshot(artifact.id, saved.id);
    }

    const keep = this.orm
      .select({ id: artifactVersions.id })
      .from(artifactVersions)
      .where(eq(artifactVersions.docId, artifact.id))
      .orderBy(desc(artifactVersions.id))
      .limit(artifact.kind === 'file' ? KEEP_FILE_VERSIONS : KEEP_VERSIONS);
    this.orm
      .delete(artifactVersions)
      .where(and(eq(artifactVersions.docId, artifact.id), notInArray(artifactVersions.id, keep)))
      .run();
  }
}
