// The documents and files of chats, in the database and blob storage.
import { sql, type Selectable } from 'kysely';
import type { ArtifactHit, ArtifactKind, ArtifactSummary, ArtifactVersion } from '@mempengy/shared/ipc';
import type { ThreadMode } from '@mempengy/shared/events';
import { HIT_START } from '@mempengy/shared/search';
import { toActor } from '@mempengy/shared/actor';
import { pendingCount } from '@mempengy/shared/outline';
import { copy } from '@mempengy/themes/active';
import type { AppDb, ArtifactsTable } from '../../domains';
import { buildSearchSnippet, insertReturningId, type BlobStore } from '../../storage';
import { currentOwnerId, ownedBySql } from '../../ownership';
import { fenced } from '../../run-leases';
import { renderBlocks } from '../../doc-blocks';
import type { LostComment } from '../../comment-follow';
import { listedSql } from './chat-kinds';
import { copyArtifacts } from './artifact-copy';
import { authorship, KEEP_FILE_VERSIONS, KEEP_VERSIONS, META_COLUMNS, toArtifact, toFormat, toKind } from './artifact-rows';
import { followComments } from './comment-follow';
import { DocBlockStore, type DbTransaction } from './doc-blocks';
import type { ArtifactBase, ArtifactChange, ArtifactData, NewArtifact, NewFile, SaveOutcome, StoredArtifact } from '../types';

type MetaRow = Pick<Selectable<ArtifactsTable>, (typeof META_COLUMNS)[number]>;

/** The columns of what a change sets, with only those it names. */
function columnsOf({ set, blocks }: ArtifactChange) {
  const columns: Partial<Selectable<ArtifactsTable>> = {};
  const named = {
    title: set.title,
    markdown: set.markdown ?? (blocks ? renderBlocks(blocks) : undefined),
    kind: set.kind,
    version: set.version,
    revision: set.revision,
    actor: set.actor,
    author: set.author,
    author_name: set.authorName,
    updated_at: set.updatedAt,
    editor: set.editor,
    editor_name: set.editorName,
    user_edited: set.isUserEdited === undefined ? undefined : Number(set.isUserEdited)
  };
  for (const [column, value] of Object.entries(named)) {
    if (value !== undefined) {
      Object.assign(columns, { [column]: value });
    }
  }

  return columns;
}

export class DatabaseArtifacts implements ArtifactData {
  private readonly blocks: DocBlockStore;

  constructor(
    private readonly db: AppDb,
    private readonly blobs: BlobStore
  ) {
    this.blocks = new DocBlockStore(db);
  }

  async list(threadId: string): Promise<ArtifactSummary[]> {
    const rows = await this.db.selectFrom('artifacts').select(META_COLUMNS).where('thread_id', '=', threadId).orderBy('id', 'asc').execute();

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

  private rowOf(executor: Pick<AppDb, 'selectFrom'>, threadId: string, docId?: number): Promise<MetaRow | undefined> {
    const query = executor.selectFrom('artifacts').select(META_COLUMNS).where('thread_id', '=', threadId);

    return docId ? query.where('id', '=', docId).executeTakeFirst() : query.orderBy('updated_at', 'desc').orderBy('id', 'desc').limit(1).executeTakeFirst();
  }

  private async stored(row: MetaRow, executor: AppDb | DbTransaction = this.db): Promise<StoredArtifact> {
    const artifact = toArtifact(row);

    return {
      artifact,
      blocks: artifact.kind === 'doc' ? await this.blocks.list(artifact.id, executor) : [],
      isUserEdited: row.user_edited === 1,
      fileKey: row.blob_key
    };
  }

  async read(threadId: string, docId?: number): Promise<StoredArtifact | null> {
    const row = await this.rowOf(this.db, threadId, docId);

    return row ? this.stored(row) : null;
  }

  /** Stores a file first, as a blob cannot be part of a transaction, and takes it away again when what names it is not saved. */
  private async keepingFile<Result>(
    file: NewFile | undefined,
    work: (fileKey: string | null) => Promise<Result>,
    isKept: (result: Result) => boolean = () => true
  ) {
    const key = file ? await this.blobs.put(file.bytes, { contentType: file.contentType, filename: file.filename, ownerId: currentOwnerId() }) : null;
    let result: Result;
    try {
      result = await work(key);
    } catch (e) {
      if (key) {
        await this.blobs.delete(key);
      }

      throw e;
    }

    if (key && !isKept(result)) {
      await this.blobs.delete(key);
    }

    return result;
  }

  create(threadId: string, artifact: NewArtifact): Promise<StoredArtifact> {
    return this.keepingFile(artifact.file, (fileKey) =>
      fenced(this.db, threadId, async (tx) => {
        // The row has an owner of its own but hangs on the chat, so the chat is looked up: that read is narrowed to the caller.
        const chat = await tx.selectFrom('threads').select('id').where('id', '=', threadId).executeTakeFirst();
        if (!chat) {
          throw new Error(copy.system.chats.conversationNotFound);
        }

        const id = await insertReturningId(
          tx,
          tx.insertInto('artifacts').values({
            thread_id: threadId,
            title: artifact.title,
            markdown: artifact.blocks.length ? renderBlocks(artifact.blocks) : artifact.markdown,
            version: 1,
            kind: artifact.kind,
            format: artifact.format ?? null,
            blob_key: fileKey,
            actor: artifact.actor,
            author: artifact.author,
            author_name: artifact.authorName,
            editor: artifact.editor,
            editor_name: artifact.editorName,
            created_at: artifact.updatedAt,
            updated_at: artifact.updatedAt
          })
        );
        await this.blocks.store(id, artifact.blocks, tx);

        return this.stored((await this.rowOf(tx, threadId, id))!, tx);
      })
    );
  }

  save(threadId: string, docId: number, base: ArtifactBase, change: ArtifactChange): Promise<SaveOutcome> {
    return this.keepingFile(
      change.file,
      (fileKey) => fenced(this.db, threadId, (tx) => this.saveIn(tx, { threadId, docId, base }, change, fileKey)),
      (outcome) => outcome.isSaved
    );
  }

  private async saveIn(
    tx: DbTransaction,
    { threadId, docId, base }: { threadId: string; docId: number; base: ArtifactBase },
    change: ArtifactChange,
    fileKey: string | null
  ): Promise<SaveOutcome> {
    // A write that changes nothing checks the state and takes the row's lock, so no other save comes between.
    let check = tx
      .updateTable('artifacts')
      .set({ version: base.version })
      .where('id', '=', docId)
      .where('thread_id', '=', threadId)
      .where('version', '=', base.version)
      .where('revision', '=', base.revision);
    check = base.fileKey === null ? check.where('blob_key', 'is', null) : check.where('blob_key', '=', base.fileKey);
    const checked = await check.executeTakeFirst();
    if (!Number(checked.numUpdatedRows)) {
      return { isSaved: false };
    }

    const before = (await this.rowOf(tx, threadId, docId))!;
    if (change.isSnapshot) {
      await this.snapshot(tx, before);
    }

    if (change.blocks) {
      await this.blocks.store(docId, change.blocks, tx);
    }

    const columns = { ...columnsOf(change), ...(fileKey ? { blob_key: fileKey } : {}) };
    if (Object.keys(columns).length) {
      await tx.updateTable('artifacts').set(columns).where('id', '=', docId).execute();
    }

    const saved = await this.stored((await this.rowOf(tx, threadId, docId))!, tx);
    let lost: LostComment[] = [];
    // A document that stops being one keeps no blocks, so its comments lose their words.
    if (change.blocks && toKind(before.kind) === 'doc') {
      lost = await followComments(tx, { threadId, docId }, saved.blocks);
    }

    return { isSaved: true, artifact: saved, lost };
  }

  private async snapshot(tx: DbTransaction, row: MetaRow): Promise<void> {
    const kind = toKind(row.kind);
    const versionId = await insertReturningId(
      tx,
      tx.insertInto('artifact_versions').values({
        doc_id: row.id,
        version: row.version,
        title: row.title,
        markdown: row.markdown,
        blob_key: kind === 'file' ? row.blob_key : null,
        at: Date.now(),
        actor: row.actor
      })
    );
    if (kind === 'doc') {
      await this.blocks.snapshot(row.id, versionId, tx);
    }

    const keep = await tx
      .selectFrom('artifact_versions')
      .select('id')
      .where('doc_id', '=', row.id)
      .orderBy('id', 'desc')
      .limit(kind === 'file' ? KEEP_FILE_VERSIONS : KEEP_VERSIONS)
      .execute();
    await tx
      .deleteFrom('artifact_versions')
      .where('doc_id', '=', row.id)
      .where(
        'id',
        'not in',
        keep.map((version) => version.id)
      )
      .execute();
  }

  async remove(threadId: string, docId: number): Promise<void> {
    await fenced(this.db, threadId, async (tx) => {
      await tx.deleteFrom('comments').where('thread_id', '=', threadId).where('doc_id', '=', docId).execute();
      await tx.deleteFrom('artifacts').where('id', '=', docId).where('thread_id', '=', threadId).execute(); // versions go with it
    });
  }

  async versions(threadId: string, docId: number): Promise<ArtifactVersion[]> {
    if (!(await this.rowOf(this.db, threadId, docId))) {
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

  /** A saved version of an artifact of this chat. */
  private async versionRow(threadId: string, docId: number, versionId: number) {
    if (!(await this.rowOf(this.db, threadId, docId))) {
      return undefined;
    }

    return this.db
      .selectFrom('artifact_versions')
      .select(['title', 'markdown', 'blob_key'])
      .where('id', '=', versionId)
      .where('doc_id', '=', docId)
      .executeTakeFirst();
  }

  async version(threadId: string, docId: number, versionId: number) {
    const row = await this.versionRow(threadId, docId, versionId);

    return row ? { title: row.title, markdown: row.markdown, hasFile: Boolean(row.blob_key), blocks: await this.blocks.versionBlocks(versionId) } : null;
  }

  async textAt(threadId: string, docId: number, version: number): Promise<string | null> {
    if (!(await this.rowOf(this.db, threadId, docId))) {
      return null;
    }

    const row = await this.db
      .selectFrom('artifact_versions')
      .select('markdown')
      .where('doc_id', '=', docId)
      .where('version', '=', version)
      .orderBy('id', 'asc')
      .limit(1)
      .executeTakeFirst();

    return row?.markdown ?? null;
  }

  async bytes(threadId: string, docId: number, versionId?: number): Promise<Uint8Array | null> {
    const current = await this.rowOf(this.db, threadId, docId);
    if (!current || toKind(current.kind) !== 'file') {
      return null;
    }

    const version = versionId ? await this.versionRow(threadId, docId, versionId) : undefined;
    const fileKey = versionId ? version?.blob_key : current.blob_key;

    return fileKey ? this.blobs.get(fileKey) : null;
  }

  async search(query: string, mode: ThreadMode, limit: number): Promise<ArtifactHit[]> {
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

  allDocuments(): Promise<{ id: number; title: string; markdown: string }[]> {
    return this.db.selectFrom('artifacts').select(['id', 'title', 'markdown']).where('kind', '=', 'doc').orderBy('id', 'asc').execute();
  }

  async copyThread(fromThreadId: string, toThreadId: string): Promise<[number, number][]> {
    return [...(await copyArtifacts(this.db, fromThreadId, toThreadId))];
  }
}
