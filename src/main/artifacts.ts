import { and, eq } from 'drizzle-orm';
import { artifactVersions, artifacts, comments } from './schema';
import type { Artifact, ArtifactKind, OfficeFormat } from '../shared/ipc';
import type { Actor } from '../shared/actor';
import { splitBlocks } from '../shared/block-merge';
import { headingOf as blockHeading } from '../shared/block-ids';
import type { BlockWrite } from '../shared/block-write';
import { decodeReferences, retitle } from '../shared/doc-title';
import { copy } from '../themes/active';
import { copyArtifacts } from './artifact-copy';
import { ArtifactWriter } from './artifact-writer';
import { reconcileWrite } from './artifact-reconcile';
import { checkBytes, headingOf, type WriteOpts } from './artifact-rows';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';
import { editsAsWrites } from './doc-block-edits';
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
  create(threadId: string, title: string, markdown: string, { kind = 'doc', ...opts }: { kind?: ArtifactKind } & WriteOpts = {}): Artifact {
    if (kind === 'office') {
      throw new Error('Office files are made with createOffice.');
    }

    const name = decodeReferences(title).trim() || (kind === 'doc' ? headingOf(markdown) : undefined) || copy.system.artifacts.untitled;
    const same = this.list(threadId).find((document) => document.kind === kind && document.title.toLowerCase() === name.toLowerCase());
    if (same) {
      return this.write(threadId, same.id, { title: same.title, markdown, kind, ...opts });
    }

    const born = this.born(opts);
    // A document's text comes in once, as the blocks it is made of; what is stored of it is what those blocks render to.
    const pieces = kind === 'doc' ? splitBlocks(markdown) : [];
    const row = this.orm
      .insert(artifacts)
      .values({ threadId, title: name, markdown: kind === 'doc' ? renderBlocks(pieces) : markdown, version: 1, kind, ...born })
      .returning({ id: artifacts.id })
      .get();
    if (pieces.length) {
      this.blocks.replaceWith(row.id, pieces, 1);
    }

    this.changed(threadId, row.id, 1, born.actor);

    return this.need(threadId, row.id);
  }

  /** Agent write to an existing document: replaces the whole text and records the old text as a version. */
  write(
    threadId: string,
    docId: number | undefined,
    { title, markdown, kind, ...opts }: { title?: string; markdown: string; kind?: ArtifactKind } & WriteOpts
  ): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind === 'office' || kind === 'office') {
      throw new Error(`#${cur.id} is an Office file; its text cannot be rewritten as markdown.`);
    }

    if (cur.kind === 'doc' && (kind ?? 'doc') === 'doc') {
      return this.replaceDocument(threadId, cur, { markdown, title }, opts);
    }

    const text = opts.baseVersion === undefined ? markdown : reconcileWrite(this.orm, cur, opts.baseVersion, markdown);
    this.assertFree(cur, text, opts);
    this.snapshot(cur);
    const nextKind = kind ?? cur.kind;
    const next = {
      kind: nextKind,
      title: decodeReferences(title ?? '').trim() || (nextKind === 'doc' ? headingOf(text) : undefined) || cur.title,
      version: cur.version + 1,
      actor: opts.actor ?? 'persona'
    };
    this.orm
      .update(artifacts)
      .set({ ...next, revision: cur.revision + 1, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    if (cur.kind === 'doc') {
      this.blocks.clear(cur.id);
    }

    if (nextKind === 'doc') {
      // A file of another kind becoming a document: its text is split into blocks, once.
      const pieces = splitBlocks(text);
      this.blocks.replaceWith(cur.id, pieces, cur.revision + 1);
      this.orm
        .update(artifacts)
        .set({ markdown: renderBlocks(pieces) })
        .where(eq(artifacts.id, cur.id))
        .run();
    }

    this.keepUp(threadId, cur, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /**
   * A whole text written over a document. Its blocks are all new: nothing is matched with the old ones, so a lock or an open comment of
   * the old ones is gone with them. A write that says the version it was made on is refused when the document has moved on since.
   */
  private replaceDocument(threadId: string, cur: Artifact, { markdown, title }: { markdown: string; title?: string }, opts: WriteOpts): Artifact {
    if (opts.baseVersion !== undefined) {
      if (opts.baseVersion > cur.version) {
        throw new Error(`Version ${opts.baseVersion} of #${cur.id} does not exist; it is at version ${cur.version}. Call artifact_read.`);
      }

      const isUserEdited = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 1;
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
  edit(threadId: string, docId: number | undefined, { edits, ...opts }: { edits: TextEdit[] } & WriteOpts): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind === 'office') {
      throw new Error(`#${cur.id} is an Office file. Change it with the Office tools, not artifact_edit.`);
    }

    if (cur.kind === 'doc') {
      // Each edit changes the blocks it falls in, so a block it does not touch keeps its ID, and what the user wrote elsewhere stays.
      return this.applyOperations(threadId, cur, { operations: editsAsWrites(this.blocks.list(cur.id), edits) }, { ...opts, baseRevision: undefined });
    }

    return this.write(threadId, cur.id, { markdown: applyTextEdits(cur.markdown, edits), ...opts });
  }

  /**
   * User edit of a flow, a surface or a canvas from its editor: updates in place. Only the first edit after an agent write snapshots, so
   * typing does not flood the history. `base` is the text the editor last saw: when it is not what is stored, nothing is written and the
   * stored artifact comes back, for the editor to ask the user. A document is saved by `saveBlocks`, and a file by `saveBytes`.
   */
  save(threadId: string, docId: number, edited: string, base?: string): Artifact | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind === 'office') {
      return null;
    }

    if (cur.kind === 'doc') {
      throw new Error(`#${cur.id} is a document: it is saved as operations on its blocks.`);
    }

    if (base !== undefined && base !== cur.markdown) {
      return cur;
    }

    if (edited === cur.markdown) {
      return cur;
    }

    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0;
    if (fresh) {
      this.snapshot(cur);
    }

    this.orm
      .update(artifacts)
      .set({ markdown: edited, revision: cur.revision + 1, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, docId);
  }

  /**
   * Agent create of a Word, Excel or PowerPoint file. `markdown` is its text rendering (the engine's export), kept for search and for
   * reading without opening the file. Like `create`, a title that already exists for an office file replaces it as a new version.
   */
  createOffice(
    threadId: string,
    title: string,
    { format, bytes, markdown, ...opts }: { format: OfficeFormat; bytes: Uint8Array; markdown: string } & WriteOpts
  ): Artifact {
    checkBytes(bytes);
    const name = decodeReferences(title).trim() || copy.system.artifacts.untitled;
    const same = this.list(threadId).find(
      (document) => document.kind === 'office' && document.format === format && document.title.toLowerCase() === name.toLowerCase()
    );
    if (same) {
      return this.writeOffice(threadId, same.id, { bytes, markdown, ...opts });
    }

    const born = this.born(opts);
    const row = this.orm
      .insert(artifacts)
      .values({ threadId, title: name, markdown, version: 1, kind: 'office', format, bytes: Buffer.from(bytes), ...born })
      .returning({ id: artifacts.id })
      .get();
    this.changed(threadId, row.id, 1, born.actor);

    return this.need(threadId, row.id);
  }

  /**
   * The user renames an artifact. Names need not be unique: artifacts are told apart by id. A Markdown document is named by its title,
   * so that line is renamed with it.
   */
  rename(threadId: string, docId: number, title: string, opts: WriteOpts = {}): Artifact {
    const cur = this.need(threadId, docId);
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

    this.assertFree(cur, cur.markdown, opts, { isRename: true });
    this.orm
      .update(artifacts)
      .set({ title: name, revision: cur.revision + 1, ...this.edited(opts.actor ?? 'persona') })
      .where(eq(artifacts.id, cur.id))
      .run();

    return this.need(threadId, docId);
  }

  /** A document is named by its first block, a level one heading: renaming it changes that block, or adds one. It is no new version. */
  private renameDocument(threadId: string, cur: Artifact, name: string, opts: WriteOpts): Artifact {
    const [first] = this.blocks.list(cur.id);
    const isTitled = !!first && blockHeading(first.text)?.level === 1;
    const titled = retitle(isTitled ? first.text : '', name).trim();
    const operations: BlockWrite[] = isTitled
      ? [{ kind: 'update', id: first.id, text: titled }]
      : [{ kind: 'insert', after: null, text: titled, tight: false }];
    const revision = cur.revision + 1;
    const markdown = this.orm.transaction(() => {
      const before = this.blocks.list(cur.id);
      const blocks = this.blocks.apply(cur.id, operations, { revision, isLenient: true });
      const text = renderBlocks(blocks);
      this.assertFree(cur, text, opts, { isRename: true, blocks: { before, after: blocks } });

      return text;
    });
    this.orm
      .update(artifacts)
      .set({ title: name, markdown, revision, ...this.edited(opts.actor ?? 'persona') })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.keepUp(threadId, cur, opts);

    return this.need(threadId, cur.id);
  }

  /** The user deletes an artifact, with its history and comments. The agent cannot do this. */
  remove(threadId: string, docId: number): void {
    const cur = this.need(threadId, docId);
    this.orm
      .delete(comments)
      .where(and(eq(comments.threadId, threadId), eq(comments.docId, cur.id)))
      .run();
    this.orm.delete(artifacts).where(eq(artifacts.id, cur.id)).run(); // versions go with it
  }

  /** Agent write to an Office file: replaces the file and records the old one as a version. */
  writeOffice(
    threadId: string,
    docId: number | undefined,
    { bytes, markdown, title, ...opts }: { bytes: Uint8Array; markdown: string; title?: string } & WriteOpts
  ): Artifact {
    checkBytes(bytes);
    const cur = this.need(threadId, docId);
    if (cur.kind !== 'office') {
      throw new Error(`#${cur.id} is not an Office file.`);
    }

    this.snapshot(cur);
    this.followSlides(threadId, cur, bytes);
    const next = { title: decodeReferences(title ?? '').trim() || cur.title, version: cur.version + 1, actor: opts.actor ?? 'persona' };
    this.orm
      .update(artifacts)
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown, bytes: Buffer.from(bytes), userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /**
   * User edit from the Office editor: updates in place. Like `save`, only the first edit after an agent write snapshots.
   * The editor also saves after merging an agent's change; `byUser` false keeps that change credited to the agent.
   */
  saveBytes(threadId: string, docId: number, { bytes, markdown, byUser = true }: { bytes: Uint8Array; markdown?: string; byUser?: boolean }) {
    checkBytes(bytes);
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind !== 'office') {
      return;
    }

    const content = { bytes: Buffer.from(bytes), ...(markdown === undefined ? {} : { markdown }) };
    this.followSlides(threadId, cur, bytes);
    if (!byUser) {
      this.orm.update(artifacts).set(content).where(eq(artifacts.id, cur.id)).run();

      return;
    }

    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0;
    if (fresh) {
      this.snapshot(cur);
    }

    this.orm
      .update(artifacts)
      .set({ ...content, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.changed(threadId, cur.id, cur.version, 'user');
  }

  /** Restoring is itself a write, so it can be undone. */
  restore(threadId: string, docId: number, versionId: number, opts: WriteOpts = {}): Artifact | null {
    const row = this.orm
      .select({ title: artifactVersions.title, markdown: artifactVersions.markdown, bytes: artifactVersions.bytes })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.id, versionId), eq(artifactVersions.docId, docId)))
      .get();
    if (!row) {
      return this.get(threadId, docId);
    }

    const cur = this.get(threadId, docId);
    if (cur?.kind === 'office') {
      return row.bytes ? this.writeOffice(threadId, docId, { bytes: row.bytes, markdown: row.markdown, title: row.title, ...opts }) : cur;
    }

    if (cur?.kind === 'doc') {
      // The version's own blocks come back with the IDs they had, so what hangs on them (locks, comments) is on the same blocks again.
      return this.swapBlocks(threadId, cur, { pieces: this.blocks.versionBlocks(versionId), title: row.title }, opts);
    }

    return this.write(threadId, docId, { title: row.title, markdown: row.markdown, ...opts });
  }

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  copyThread(fromThreadId: string, toThreadId: string): Map<number, number> {
    return copyArtifacts(this.orm, fromThreadId, toThreadId);
  }
}
