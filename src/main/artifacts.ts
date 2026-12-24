import { and, eq } from 'drizzle-orm';
import { artifactVersions, artifacts, comments } from './schema';
import type { Artifact, ArtifactKind, OfficeFormat } from '../shared/ipc';
import type { Actor } from '../shared/actor';
import { mergeMarkdown } from '../shared/block-merge';
import { decodeReferences, retitle } from '../shared/doc-title';
import { copy } from '../themes/active';
import { copyArtifacts } from './artifact-copy';
import { ArtifactWriter } from './artifact-writer';
import { reconcileWrite } from './artifact-reconcile';
import { checkBytes, headingOf, nameAfterEdit, type WriteOpts } from './artifact-rows';
import { applyTextEdits, type TextEdit } from './artifact-text-edits';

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
    const row = this.orm
      .insert(artifacts)
      .values({ threadId, title: name, markdown, version: 1, kind, ...born })
      .returning({ id: artifacts.id })
      .get();
    this.syncBlocks(row.id, kind, markdown, 1);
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
    this.syncBlocks(cur.id, nextKind, text, cur.revision + 1);
    this.keepUp(threadId, cur, text, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /** Agent edit: replaces exact pieces of text as one new version, or changes nothing. Throws a message the model can act on. */
  edit(threadId: string, docId: number | undefined, { edits, ...opts }: { edits: TextEdit[] } & WriteOpts): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind === 'office') {
      throw new Error(`#${cur.id} is an Office file. Change it with the Office tools, not artifact_edit.`);
    }

    return this.write(threadId, cur.id, { markdown: applyTextEdits(cur.markdown, edits), ...opts });
  }

  /**
   * User edit from the editor: updates in place. Only the first edit after an agent write snapshots, so typing does not flood the history.
   * A document editor also gives `base`, its text when it was last in step with the store, and its changes since are merged into what
   * is stored now, so a save never undoes a write it has not seen. The other kinds cannot be merged: when `base` is not what is stored,
   * nothing is written and the stored artifact comes back, for the editor to ask the user.
   */
  save(threadId: string, docId: number, edited: string, base?: string): Artifact | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind === 'office') {
      return null;
    } // a file is saved with saveBytes

    if (cur.kind !== 'doc' && base !== undefined && base !== cur.markdown) {
      return cur;
    }

    const markdown = cur.kind === 'doc' && base !== undefined ? mergeMarkdown(base, edited, cur.markdown) : edited;
    if (markdown === cur.markdown) {
      return cur;
    }

    const fresh = this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0;
    if (fresh) {
      this.snapshot(cur);
    }

    const title = cur.kind === 'doc' ? nameAfterEdit(cur, markdown) : cur.title;
    this.orm
      .update(artifacts)
      .set({ markdown, title, revision: cur.revision + 1, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.syncBlocks(cur.id, cur.kind, markdown, cur.revision + 1);
    this.keepUp(threadId, cur, markdown);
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

    const markdown = cur.kind === 'doc' ? retitle(cur.markdown, name) : cur.markdown;
    this.assertFree(cur, markdown, opts, { isRename: true });
    this.orm
      .update(artifacts)
      .set({ title: name, markdown, revision: cur.revision + 1, ...this.edited(opts.actor ?? 'persona') })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.syncBlocks(cur.id, cur.kind, markdown, cur.revision + 1);
    this.keepUp(threadId, cur, markdown, opts);

    return this.need(threadId, docId);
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

    const written = this.write(threadId, docId, { title: row.title, markdown: row.markdown, ...opts });
    // The version's blocks come back with their own IDs, so what hangs on them (locks, comments) is on the same blocks again.
    if (written.kind === 'doc' && this.blocks.versionBlocks(versionId).length) {
      this.blocks.restore(docId, versionId, written.revision);

      return this.get(threadId, docId); // read again: the block IDs are the version's now
    }

    return written;
  }

  /** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
  copyThread(fromThreadId: string, toThreadId: string): Map<number, number> {
    return copyArtifacts(this.orm, fromThreadId, toThreadId);
  }
}
