import { assertHeld } from './run-leases';
import { insertReturningId } from './storage';
import { currentOwnerId } from './ownership';
import type { Artifact, ArtifactKind, FileFormat } from '@mempengy/shared/ipc';
import type { Actor } from '@mempengy/shared/actor';
import { splitBlocks } from '@mempengy/shared/block-merge';
import { headingOf as blockHeading } from '@mempengy/shared/block-ids';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { decodeReferences, retitle } from '@mempengy/shared/doc-title';
import { copy } from '@mempengy/themes/active';
import { copyArtifacts } from './artifact-copy';
import { ArtifactWriter } from './artifact-writer';
import { reconcileWrite } from './artifact-reconcile';
import { checkBytes, headingOf, MIME_OF_FORMAT, type WriteOpts } from './artifact-rows';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';
import { renderBlocks } from './doc-blocks';

export { headingOf, MAX_OFFICE_BYTES, type People, type WriteOpts } from './artifact-rows';

/**
 * The documents of a chat. The agent writes them through tools; the user edits them in BlockNote and the editor
 * saves back as markdown. Each agent write first stores the previous text as a version. Every method that takes a
 * doc id also checks it belongs to the chat, so one chat can never reach another's documents.
 */
export class ArtifactStore extends ArtifactWriter {
  /** Who a create call says the artifact is by: "user", the persona or a member of the chat. Undefined when it does not say. */
  authorNamed(threadId: string, name: string | undefined): Actor | undefined {
    const trimmedName = name?.trim();
    if (!trimmedName) {
      return undefined;
    }

    if (trimmedName.toLowerCase() === 'user') {
      return 'user';
    }

    const found = this.people?.find(threadId, trimmedName);
    if (found) {
      return found;
    }

    const others = (this.people?.names(threadId) ?? []).map((takenName) => `"${takenName}"`);
    throw new Error(`There is no one called "${trimmedName}" in this chat. Set author to ${['"user"', ...others].join(', ')}, or leave it out.`);
  }

  /**
   * Agent create. A title that matches an existing artifact of the same kind (ignoring case) replaces that one, so rewriting
   * does not leave duplicates; a new title or a different kind starts a new artifact.
   */
  async create(threadId: string, title: string, markdown: string, { kind = 'doc', ...opts }: { kind?: ArtifactKind } & WriteOpts = {}): Promise<Artifact> {
    if (kind === 'file') {
      throw new Error('Office files are made with createFile.');
    }

    await assertHeld(this.db, threadId);

    const name = decodeReferences(title).trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || copy.system.artifacts.untitled;
    const same = (await this.list(threadId)).find((document) => document.kind === kind && document.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.write(threadId, same.id, { title: same.title, markdown, kind, ...opts });
    }

    const born = this.born(opts);
    // A document's text comes in once, as the blocks it is made of; what is stored of it is what those blocks render to.
    const pieces = kind === 'doc' ? splitBlocks(markdown) : [];
    const id = await insertReturningId(
      this.db,
      this.db
        .insertInto('artifacts')
        .values({ thread_id: threadId, title: name, markdown: kind === 'doc' ? renderBlocks(pieces) : markdown, version: 1, kind, ...born })
    );
    if (pieces.length) {
      await this.blocks.replaceWith(id, pieces, 1);
    }

    this.changed(threadId, id, 1, born.actor);

    return this.need(threadId, id);
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  async write(
    threadId: string,
    docId: number | undefined,
    { title, markdown, kind, ...opts }: { title?: string; markdown: string; kind?: ArtifactKind } & WriteOpts
  ): Promise<Artifact> {
    await assertHeld(this.db, threadId);
    const cur = await this.need(threadId, docId);
    if (cur.kind === 'file' || kind === 'file') {
      throw new Error(`#${cur.id} is an Office file; its text cannot be rewritten as markdown.`);
    }

    if (cur.kind === 'doc' && (kind ?? 'doc') === 'doc') {
      return this.replaceDocument(threadId, cur, { markdown, title }, opts);
    }

    const text = opts.baseVersion === undefined ? markdown : await reconcileWrite(this.db, cur, opts.baseVersion, markdown);
    await this.assertFree(cur, text, opts);
    await this.snapshot(cur);
    const nextKind = kind ?? cur.kind;
    const next = {
      kind: nextKind,
      title: decodeReferences(title ?? '').trim() || (nextKind === 'doc' ? headingOf(text) : undefined) || cur.title,
      version: cur.version + 1,
      actor: opts.actor ?? 'persona'
    };
    await this.db
      .updateTable('artifacts')
      .set({ ...next, revision: cur.revision + 1, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, user_edited: 0 })
      .where('id', '=', cur.id)
      .execute();
    if (cur.kind === 'doc') {
      await this.blocks.clear(cur.id);
    }

    if (nextKind === 'doc') {
      // A file of another kind becoming a document: its text is split into blocks, once.
      const pieces = splitBlocks(text);
      await this.blocks.replaceWith(cur.id, pieces, cur.revision + 1);
      await this.db
        .updateTable('artifacts')
        .set({ markdown: renderBlocks(pieces) })
        .where('id', '=', cur.id)
        .execute();
    }

    await this.keepUp(threadId, cur, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return (await this.get(threadId, cur.id))!;
  }

  /**
   * A whole text written over a document. Its blocks are all new: nothing is matched with the old ones, so a lock or an open comment of
   * the old ones is gone with them. A write that says the version it was made on is refused when the document has moved on since.
   */
  private async replaceDocument(
    threadId: string,
    cur: Artifact,
    { markdown, title }: { markdown: string; title?: string },
    opts: WriteOpts
  ): Promise<Artifact> {
    if (opts.baseVersion !== undefined) {
      if (opts.baseVersion > cur.version) {
        throw new Error(`Version ${opts.baseVersion} of #${cur.id} does not exist; it is at version ${cur.version}. Call artifact_read.`);
      }

      const row = await this.db.selectFrom('artifacts').select('user_edited').where('id', '=', cur.id).executeTakeFirst();
      const isUserEdited = row?.user_edited === 1;
      if (opts.baseVersion < cur.version || isUserEdited) {
        throw new Error(
          `#${cur.id} changed since you read it (you read version ${opts.baseVersion}, it is now version ${cur.version}${isUserEdited ? ", with the user's edits" : ''}). Call artifact_read and change it with artifact_edit or artifact_block, which keep what others wrote.`
        );
      }
    }

    const pieces = splitBlocks(markdown);
    const name = decodeReferences(title ?? '').trim() || headingOf(renderBlocks(pieces)) || cur.title;

    return this.swapBlocks(threadId, cur, { pieces, title: name }, opts);
  }

  /** Agent edit: replaces exact pieces of text as one new version, or changes nothing. Throws a message the model can act on. */
  async edit(threadId: string, docId: number | undefined, { edits, ...opts }: { edits: TextEdit[] } & WriteOpts): Promise<Artifact> {
    const cur = await this.need(threadId, docId);
    if (cur.kind === 'file') {
      throw new Error(`#${cur.id} is an Office file. Change it with the Office tools, not artifact_edit.`);
    }

    if (cur.kind === 'doc') {
      throw new Error(`#${cur.id} is a document: change it with artifact_block, by block ID.`);
    }

    return this.write(threadId, cur.id, { markdown: applyTextEdits(cur.markdown, edits), ...opts });
  }

  /**
   * User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the
   * history. `base` is the text the editor last saw: when it is not what is stored, nothing is written and the stored artifact comes back.
   * A document is saved by `saveBlocks`, and a file by `saveBytes`.
   */
  async save(threadId: string, docId: number, edited: string, base?: string): Promise<Artifact | null> {
    const cur = await this.get(threadId, docId);
    if (!cur || cur.kind === 'file') {
      return null;
    }

    if (base !== undefined && base !== cur.markdown) {
      return cur;
    }

    if (edited === cur.markdown) {
      return cur;
    }

    if (cur.kind === 'doc') {
      throw new Error(`#${cur.id} is a document: it is saved as operations on its blocks.`);
    }

    const row = await this.db.selectFrom('artifacts').select('user_edited').where('id', '=', cur.id).executeTakeFirst();
    if (row?.user_edited === 0) {
      await this.snapshot(cur);
    }

    await this.db
      .updateTable('artifacts')
      .set({ markdown: edited, revision: cur.revision + 1, ...this.edited('user'), user_edited: 1, actor: 'user' })
      .where('id', '=', cur.id)
      .execute();
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, docId);
  }

  /**
   * Agent create of a Word, Excel or PowerPoint file. `markdown` is its text rendering (the engine's export), kept for search and for
   * reading without opening the file. Like `create`, a title that already exists for an office file replaces it as a new version.
   */
  async createFile(
    threadId: string,
    title: string,
    { format, bytes, markdown, ...opts }: { format: FileFormat; bytes: Uint8Array; markdown: string } & WriteOpts
  ): Promise<Artifact> {
    checkBytes(bytes);
    await assertHeld(this.db, threadId);
    const name = decodeReferences(title).trim() || copy.system.artifacts.untitled;
    const same = (await this.list(threadId)).find(
      (document) => document.kind === 'file' && document.format === format && document.title.toLowerCase() === name.toLowerCase()
    );
    if (same) {
      return this.writeOffice(threadId, same.id, { bytes, markdown, ...opts });
    }

    const born = this.born(opts);
    const blobKey = await this.blobs.put(bytes, {
      contentType: MIME_OF_FORMAT[format] ?? 'application/octet-stream',
      ownerId: currentOwnerId(),
      filename: `${name}.${format}`
    });
    const id = await insertReturningId(
      this.db,
      this.db.insertInto('artifacts').values({ thread_id: threadId, title: name, markdown, version: 1, kind: 'file', format, blob_key: blobKey, ...born })
    );
    this.changed(threadId, id, 1, born.actor);

    return this.need(threadId, id);
  }

  /**
   * The user renames an artifact. Names need not be unique: artifacts are told apart by id. A Markdown document is named by its title,
   * so that line is renamed with it.
   */
  async rename(threadId: string, docId: number, title: string, opts: WriteOpts = {}): Promise<Artifact> {
    const cur = await this.need(threadId, docId);
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) {
      throw new Error(copy.system.artifacts.needName);
    }

    if (name.length > 120) {
      throw new Error(copy.system.artifacts.nameTooLong);
    }

    if (cur.kind === 'doc') {
      return this.renameDocument(threadId, cur, name, opts);
    }

    await this.assertFree(cur, cur.markdown, opts, { isRename: true });
    await this.db
      .updateTable('artifacts')
      .set({ title: name, revision: cur.revision + 1, ...this.edited(opts.actor ?? 'persona') })
      .where('id', '=', cur.id)
      .execute();

    return this.need(threadId, docId);
  }

  /** A document is named by its first block, a level one heading: renaming it changes that block, or adds one. It is no new version. */
  private async renameDocument(threadId: string, cur: Artifact, name: string, opts: WriteOpts): Promise<Artifact> {
    const [first] = await this.blocks.list(cur.id);
    const isTitled = Boolean(first && blockHeading(first.text)?.level === 1);
    const titled = retitle(isTitled ? first.text : '', name).trim();
    const operations: BlockWrite[] = isTitled
      ? [{ kind: 'update', id: first.id, text: titled }]
      : [{ kind: 'insert', after: null, text: titled, tight: false }];
    const revision = cur.revision + 1;
    const before = await this.blocks.list(cur.id);
    const blocks = await this.blocks.apply(cur.id, operations, { revision, isLenient: true });
    const markdown = renderBlocks(blocks);
    try {
      await this.assertFree(cur, markdown, opts, { isRename: true, blocks: { before, after: blocks } });
    } catch (err) {
      await this.blocks.replaceWith(cur.id, before, cur.revision);
      throw err;
    }

    await this.db
      .updateTable('artifacts')
      .set({ title: name, markdown, revision, ...this.edited(opts.actor ?? 'persona') })
      .where('id', '=', cur.id)
      .execute();
    await this.keepUp(threadId, cur, opts);

    return this.need(threadId, cur.id);
  }

  /** The user deletes an artifact, with its history and comments. The agent cannot do this. */
  async remove(threadId: string, docId: number): Promise<void> {
    const cur = await this.need(threadId, docId);
    await this.db.deleteFrom('comments').where('thread_id', '=', threadId).where('doc_id', '=', cur.id).execute();
    await this.db.deleteFrom('artifacts').where('id', '=', cur.id).execute(); // versions go with it
  }

  /** Agent write to an Office file: replaces the file and records the old one as a version. */
  async writeOffice(
    threadId: string,
    docId: number | undefined,
    { bytes, markdown, title, ...opts }: { bytes: Uint8Array; markdown: string; title?: string } & WriteOpts
  ): Promise<Artifact> {
    checkBytes(bytes);
    await assertHeld(this.db, threadId);
    const cur = await this.need(threadId, docId);
    if (cur.kind !== 'file') {
      throw new Error(`#${cur.id} is not an Office file.`);
    }

    await this.snapshot(cur);
    await this.followAnchors(threadId, cur, bytes);
    const next = { title: decodeReferences(title ?? '').trim() || cur.title, version: cur.version + 1, actor: opts.actor ?? 'persona' };
    const blobKey = await this.blobs.put(bytes, {
      contentType: (cur.format && MIME_OF_FORMAT[cur.format]) || 'application/octet-stream',
      ownerId: currentOwnerId(),
      filename: `${next.title}.${cur.format ?? 'bin'}`
    });
    await this.db
      .updateTable('artifacts')
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown, blob_key: blobKey, user_edited: 0 })
      .where('id', '=', cur.id)
      .execute();
    this.changed(threadId, cur.id, next.version, next.actor);

    return (await this.get(threadId, cur.id))!;
  }

  /**
   * User edit from the Office editor: updates in place. Like `save`, only the first edit after an agent write snapshots.
   * The editor also saves after merging an agent's change; `byUser` false keeps that change credited to the agent.
   */
  async saveBytes(
    threadId: string,
    docId: number,
    { bytes, markdown, byUser = true }: { bytes: Uint8Array; markdown?: string; byUser?: boolean }
  ): Promise<void> {
    checkBytes(bytes);
    const cur = await this.get(threadId, docId);
    if (!cur || cur.kind !== 'file') {
      return;
    }

    const blobKey = await this.blobs.put(bytes, {
      contentType: (cur.format && MIME_OF_FORMAT[cur.format]) || 'application/octet-stream',
      ownerId: currentOwnerId(),
      filename: `${cur.title}.${cur.format ?? 'bin'}`
    });
    const content = { blob_key: blobKey, ...(markdown === undefined ? {} : { markdown }) };
    await this.followAnchors(threadId, cur, bytes);
    if (!byUser) {
      await this.db.updateTable('artifacts').set(content).where('id', '=', cur.id).execute();

      return;
    }

    const row = await this.db.selectFrom('artifacts').select('user_edited').where('id', '=', cur.id).executeTakeFirst();
    if (row?.user_edited === 0) {
      await this.snapshot(cur);
    }

    await this.db
      .updateTable('artifacts')
      .set({ ...content, ...this.edited('user'), user_edited: 1, actor: 'user' })
      .where('id', '=', cur.id)
      .execute();
    this.changed(threadId, cur.id, cur.version, 'user');
  }

  /** Restoring is itself a write, so it can be undone. */
  async restore(threadId: string, docId: number, versionId: number, opts: WriteOpts = {}): Promise<Artifact | null> {
    const row = await this.db
      .selectFrom('artifact_versions')
      .select(['title', 'markdown', 'blob_key'])
      .where('id', '=', versionId)
      .where('doc_id', '=', docId)
      .executeTakeFirst();
    if (!row) {
      return this.get(threadId, docId);
    }

    const cur = await this.get(threadId, docId);
    if (cur?.kind === 'file') {
      if (!row.blob_key) {
        return cur;
      }

      const bytes = await this.blobs.get(row.blob_key);

      return bytes ? this.writeOffice(threadId, docId, { bytes, markdown: row.markdown, title: row.title, ...opts }) : cur;
    }

    if (cur?.kind === 'doc') {
      // The version's own blocks come back with the IDs they had, so what hangs on them (locks, comments) is on the same blocks again.
      return this.swapBlocks(threadId, cur, { pieces: await this.blocks.versionBlocks(versionId), title: row.title }, opts);
    }

    return this.write(threadId, docId, { title: row.title, markdown: row.markdown, ...opts });
  }

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  async copyThread(fromThreadId: string, toThreadId: string): Promise<Map<number, number>> {
    return copyArtifacts(this.db, fromThreadId, toThreadId);
  }
}
