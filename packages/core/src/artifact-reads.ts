import { sql } from 'kysely';
import { buildSearchSnippet, insertReturningId, storageRegistry, type BlobStore } from './storage';
import type { AppDb } from './domains';
import type { CursorBlock } from '@mempengy/shared/cursor-block';
import type { AnchorFollower } from './anchor-follow';
import { CursorHolds } from './cursor-hold';
import { DocBlockStore } from './doc-blocks';
import type { Identified } from '@mempengy/shared/block-ids';
import { listedSql } from './data/database/chat-kinds';
import { ownedBySql } from './ownership';
import type { Artifact, ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion, FileFormat } from '@mempengy/shared/ipc';
import type { ThreadMode } from '@mempengy/shared/events';
import { HIT_START } from '@mempengy/shared/search';
import { toActor, type Actor } from '@mempengy/shared/actor';
import { pendingCount } from '@mempengy/shared/outline';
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
  META_COLUMNS,
  toBytes
} from './artifact-rows';

/** The blocks of a document before a change and after it. */
export interface ChangedBlocks {
  before: Identified[];
  after: Identified[];
}

/** Reading the documents of a chat, and keeping their history. */
export class ArtifactReader {
  /** Set by the app: told after each change to a chat's documents or files, with the chat, the artifact, its new version and who changed it. */
  onChange?: (threadId: string, artifactId: number, version: number, actor: Actor) => void;

  /** Set by the app: the parts agents hold. Without it nothing is held. */
  locks?: ArtifactLocks;

  /** Set by the app: who else than the user and the persona can be an author. */
  people?: People;

  /** Set by the app: keeps a file's comments on the places they point at. */
  anchors?: AnchorFollower;

  /** Called before a deck is written with `after`. The comments are moved once the write is through. */
  protected async followAnchors(threadId: string, file: { id: number; format?: FileFormat }, after: Uint8Array): Promise<void> {
    const before = this.anchors && file.format && this.anchors.canFollow(file.format) ? await this.getBytes(threadId, file.id) : null;
    if (before && file.format) {
      await this.anchors?.follow({ threadId, docId: file.id, format: file.format, before, after });
    }
  }

  /** The block of each document the user is typing in. */
  protected readonly cursors: CursorHolds;

  /** The blocks of documents: their only stored form. `artifacts.markdown` of a document is what they render to, kept for search and reading, and never read back into blocks. */
  protected readonly blocks: DocBlockStore;

  /** Binary storage for Office files (`artifacts.blob_key` / `artifact_versions.blob_key`). */
  protected readonly blobs: BlobStore;

  constructor(
    protected readonly db: AppDb,
    now: () => number = Date.now,
    blobs: BlobStore = storageRegistry.createLazyBlobStore('memory:')
  ) {
    this.cursors = new CursorHolds(now);
    this.blocks = new DocBlockStore(db);
    this.blobs = blobs;
  }

  /** An agent's change is refused when it touches the block being typed in, or what another agent holds. The user's never is. */
  protected async assertFree(
    current: Artifact,
    after: string,
    { actor = 'persona' }: WriteOpts,
    change: { isRename?: boolean; blocks?: ChangedBlocks } = {}
  ): Promise<void> {
    if (actor === 'user') {
      return;
    }

    // A document's change says which blocks it goes from and to; the other kinds have no blocks.
    const named = change.blocks ?? { before: [], after: [] };
    this.cursors.assertFree(current.id, named.before, named.after);
    await this.locks?.assertFree({ artifactId: current.id, actor, before: current.markdown, after, blocks: named, isRename: change.isRename });
  }

  /** Where the user's cursor is in a document, so that an agent leaves that block alone; null when it has left. */
  async holdCursor(threadId: string, docId: number, cursor: CursorBlock | null): Promise<void> {
    const current = await this.get(threadId, docId);
    if (current?.kind === 'doc') {
      this.cursors.set(docId, cursor, await this.blocks.list(docId));
    }
  }

  /** Every written document of every chat, for a copy the user can read. */
  async allDocuments(): Promise<{ id: number; title: string; markdown: string }[]> {
    return this.db.selectFrom('artifacts').select(['id', 'title', 'markdown']).where('kind', '=', 'doc').orderBy('id', 'asc').execute();
  }

  /** Artifacts of the mode's chats that match `query`, a match in the title ahead of one in the text. Hidden chats are left out. */
  async search(query: string, mode: ThreadMode, limit = 8): Promise<ArtifactHit[]> {
    const bodyExpr = sql<string>`CASE WHEN a.kind IN ('doc', 'file') THEN a.markdown ELSE '' END`;
    const match = this.db.primitives.fullTextMatch({ indexName: 'artifacts_fts', tableAlias: 'a', columns: [sql<string>`a.title`, bodyExpr] }, query);
    if (!match) {
      return [];
    }

    const result = await sql<{ threadId: string; id: number; kind: string; format: string | null; title: string; body: string }>`
      SELECT a.thread_id AS ${sql.id('threadId')}, a.id, a.kind, a.format, a.title, ${bodyExpr} AS body
      FROM artifacts a JOIN threads t ON t.id = a.thread_id
      WHERE ${ownedBySql('t')} AND coalesce(t.mode, 'work') = ${mode} AND ${listedSql('t.kind')} AND ${match}
      ORDER BY a.updated_at DESC, a.id DESC
      LIMIT ${limit * 4}`.execute(this.db);

    const ranked = result.rows
      .map((row) => {
        const titleMatched = buildSearchSnippet(row.title, query).includes(HIT_START);
        const bodySnippet = buildSearchSnippet(row.body, query);

        return { row, titleMatched, bodySnippet };
      })
      .sort((left, right) => Number(right.titleMatched) - Number(left.titleMatched))
      .slice(0, limit);

    return ranked.map(({ row, bodySnippet }) => {
      const kind = toKind(row.kind);

      return {
        threadId: row.threadId,
        id: row.id,
        kind,
        title: row.title,
        ...(kind === 'file' ? { format: toFormat(row.format) } : {}),
        // Heading marks are noise in a one-line snippet.
        ...(bodySnippet.includes(HIT_START) ? { snippet: bodySnippet.replace(/^#{1,6} /gm, '') } : {})
      };
    });
  }

  async list(threadId: string): Promise<ArtifactSummary[]> {
    const rows = await this.db
      .selectFrom('artifacts')
      .select(['id', 'kind', 'format', 'title', 'markdown', 'version', 'updated_at', 'actor', 'created_at', 'author', 'author_name', 'editor', 'editor_name'])
      .where('thread_id', '=', threadId)
      .orderBy('id', 'asc')
      .execute();

    return rows.map((row) => {
      const kind: ArtifactKind = toKind(row.kind);

      return {
        id: row.id,
        kind,
        title: row.title,
        version: row.version,
        updatedAt: row.updated_at,
        actor: toActor(row.actor),
        ...authorship(row),
        ...(kind === 'file' ? { format: toFormat(row.format) } : {}),
        pending: kind === 'doc' ? pendingCount(row.markdown) : 0
      };
    });
  }

  /** A document by id, or, with no id, the one touched most recently. */
  async get(threadId: string, docId?: number): Promise<Artifact | null> {
    const row = docId
      ? await this.db.selectFrom('artifacts').select(META_COLUMNS).where('id', '=', docId).where('thread_id', '=', threadId).executeTakeFirst()
      : await this.db
          .selectFrom('artifacts')
          .select(META_COLUMNS)
          .where('thread_id', '=', threadId)
          .orderBy('updated_at', 'desc')
          .orderBy('id', 'desc')
          .limit(1)
          .executeTakeFirst();

    if (!row) {
      return null;
    }

    const artifact = toArtifact(row);
    if (artifact.kind !== 'doc') {
      return artifact;
    }

    return { ...artifact, blocks: (await this.blocks.list(artifact.id)).map(({ id, text, tight }) => ({ id, text, tight })) };
  }

  /** The document a write refers to. With several documents the agent must say which, so a change never lands on the wrong one. */
  protected async need(threadId: string, docId?: number): Promise<Artifact> {
    const all = await this.list(threadId);
    const names = all.map((document) => `#${document.id} "${document.title}"`).join(', ');
    if (docId) {
      const artifact = await this.get(threadId, docId);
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

    return (await this.get(threadId, all[0].id))!;
  }

  /** Same rule for the tools' reads: one document needs no id, several do. */
  async resolve(threadId: string, docId?: number): Promise<Artifact | null> {
    return docId || (await this.list(threadId)).length > 0 ? this.need(threadId, docId) : null;
  }

  /** `base`, or `base 2`, `base 3`… when a file of that kind already has the name, since a create with an existing title would replace it. */
  async freeTitle(threadId: string, base: string, kind: ArtifactKind, format?: FileFormat): Promise<string> {
    const taken = new Set(
      (await this.list(threadId)).filter((document) => document.kind === kind && document.format === format).map((document) => document.title.toLowerCase())
    );
    let suffixNumber = 1;
    let name = base;
    while (taken.has(name.toLowerCase())) {
      name = `${base} ${++suffixNumber}`;
    }

    return name;
  }

  /** The file of an Office artifact, or of one of its saved versions. Null for other kinds or an id that is not this chat's. */
  async getBytes(threadId: string, docId: number, versionId?: number): Promise<Uint8Array | null> {
    const cur = await this.get(threadId, docId);
    if (!cur || cur.kind !== 'file') {
      return null;
    }

    const blobKey = versionId
      ? (await this.db.selectFrom('artifact_versions').select('blob_key').where('id', '=', versionId).where('doc_id', '=', docId).executeTakeFirst())?.blob_key
      : (await this.db.selectFrom('artifacts').select('blob_key').where('id', '=', docId).executeTakeFirst())?.blob_key;

    if (!blobKey) {
      return null;
    }

    return toBytes(await this.blobs.get(blobKey));
  }

  async versions(threadId: string, docId: number): Promise<ArtifactVersion[]> {
    if (!(await this.get(threadId, docId))) {
      return [];
    }

    const rows = await this.db
      .selectFrom('artifact_versions')
      .select(['id', 'version', 'title', 'at', 'actor'])
      .where('doc_id', '=', docId)
      .orderBy('id', 'desc')
      .execute();

    return rows.map((version) => ({ ...version, actor: toActor(version.actor) }));
  }

  /** The blocks of a document with their IDs, for an agent that changes them by ID. */
  async listBlocks(threadId: string, docId?: number): Promise<{ id: string; text: string; tight: boolean }[]> {
    const artifact = await this.need(threadId, docId);

    return (await this.blocks.list(artifact.id)).map(({ id, text, tight }) => ({ id, text, tight }));
  }

  protected async snapshot(artifact: Artifact): Promise<void> {
    const blobKey =
      artifact.kind === 'file'
        ? ((await this.db.selectFrom('artifacts').select('blob_key').where('id', '=', artifact.id).executeTakeFirst())?.blob_key ?? null)
        : null;
    const savedId = await insertReturningId(
      this.db,
      this.db.insertInto('artifact_versions').values({
        doc_id: artifact.id,
        version: artifact.version,
        title: artifact.title,
        markdown: artifact.markdown,
        blob_key: blobKey,
        at: Date.now(),
        actor: artifact.actor
      })
    );
    if (artifact.kind === 'doc') {
      await this.blocks.snapshot(artifact.id, savedId);
    }

    const keep = await this.db
      .selectFrom('artifact_versions')
      .select('id')
      .where('doc_id', '=', artifact.id)
      .orderBy('id', 'desc')
      .limit(artifact.kind === 'file' ? KEEP_FILE_VERSIONS : KEEP_VERSIONS)
      .execute();
    const keepIds = keep.map((row) => row.id);
    if (keepIds.length) {
      await this.db.deleteFrom('artifact_versions').where('doc_id', '=', artifact.id).where('id', 'not in', keepIds).execute();
    }
  }
}
