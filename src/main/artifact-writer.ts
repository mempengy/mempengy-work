import { eq } from 'drizzle-orm';
import { artifacts } from './schema';
import type { Artifact, ArtifactKind } from '../shared/ipc';
import { memberIdOf, type Actor } from '../shared/actor';
import type { BlockWrite } from '../shared/block-write';
import { ArtifactReader } from './artifact-reads';
import { nameAfterEdit, type WriteOpts } from './artifact-rows';
import { followComments } from './comment-follow';
import { renderBlocks } from './doc-blocks';

/** The parts of writing a document that every kind of write shares, and the two writes that name blocks by ID. */
export class ArtifactWriter extends ArtifactReader {
  protected nameFor(actor: Actor): string | null {
    return (memberIdOf(actor) && this.people?.nameOf(actor)) || null;
  }

  /** The columns that say a change was made now, and by whom. */
  protected edited(actor: Actor) {
    return { updatedAt: Date.now(), editor: actor, editorName: this.nameFor(actor) };
  }

  /** The columns of a new artifact. */
  protected born(opts: WriteOpts) {
    const actor = opts.actor ?? 'persona';
    const author = opts.author ?? actor;
    const edited = this.edited(actor);

    return { actor, author, authorName: this.nameFor(author), createdAt: edited.updatedAt, ...edited };
  }

  protected reauthored(opts: WriteOpts) {
    if (!opts.reauthor) {
      return {};
    }

    const author = opts.author ?? opts.actor ?? 'persona';

    return { author, authorName: this.nameFor(author) };
  }

  /** Keeps the blocks in step with the text just stored: a document's blocks follow it, any other kind has none. */
  protected syncBlocks(artifactId: number, kind: ArtifactKind, markdown: string, revision: number) {
    if (kind === 'doc') {
      this.blocks.replaceAll(artifactId, markdown, revision);
    } else {
      this.blocks.clear(artifactId);
    }
  }

  protected changed(threadId: string, artifactId: number, version: number, actor: Actor) {
    this.onChange?.(threadId, artifactId, version, actor);
  }

  /** Moves what hangs on the text with it: the parts agents hold, and a document's comments. A failure with the comments never fails the write, which has been made. */
  protected keepUp(threadId: string, before: { id: number; kind: ArtifactKind; markdown: string }, after: string, opts: WriteOpts = {}) {
    if (before.kind !== 'doc') {
      return;
    }

    this.locks?.follow(threadId, before.id);

    try {
      const lost = followComments(this.orm, { threadId, docId: before.id }, this.blocks.list(before.id));
      if (lost.length) {
        opts.onLost?.(lost);
      }
    } catch (e) {
      console.error('Could not move the comments with the text', e);
    }
  }

  /**
   * The user's edit as operations on blocks, by the IDs the editor and the store share. The user is never refused: a block that is gone
   * is skipped, and one the editor made is added. Only the first edit after an agent write snapshots, as with `save`.
   */
  saveBlocks(threadId: string, docId: number, operations: BlockWrite[]): Artifact | null {
    const cur = this.get(threadId, docId);
    if (!cur || cur.kind !== 'doc') {
      return null;
    }

    if (!operations.length) {
      return cur;
    }

    const revision = cur.revision + 1;
    const markdown = this.orm.transaction(() => {
      if (this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0) {
        this.snapshot(cur);
      }

      this.keepBlocks(cur);

      return renderBlocks(this.blocks.apply(cur.id, operations, { revision, isLenient: true }));
    });
    const title = nameAfterEdit(cur, markdown);
    this.orm
      .update(artifacts)
      .set({ markdown, title, revision, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.keepUp(threadId, cur, markdown);
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, docId);
  }

  /**
   * An agent's change to a document as operations on blocks named by ID. Another actor's hold, or the user's cursor, on a block it
   * touches refuses the whole write, as does a block that changed after `baseRevision`. Other blocks may have changed freely. The
   * write is one new version.
   */
  applyBlocks(threadId: string, docId: number | undefined, operations: BlockWrite[], opts: WriteOpts = {}): Artifact {
    const cur = this.need(threadId, docId);
    if (cur.kind !== 'doc') {
      throw new Error(`#${cur.id} is not a document, so it has no blocks.`);
    }

    if (opts.baseRevision !== undefined && opts.baseRevision > cur.revision) {
      throw new Error(`Revision ${opts.baseRevision} of #${cur.id} does not exist; it is at revision ${cur.revision}. Call artifact_read.`);
    }

    const next = { version: cur.version + 1, revision: cur.revision + 1, actor: opts.actor ?? 'persona' };
    const text = this.orm.transaction(() => {
      this.snapshot(cur);
      this.keepBlocks(cur);
      const before = this.blocks.list(cur.id);
      const blocks = this.blocks.apply(cur.id, operations, { baseRevision: opts.baseRevision, revision: next.revision });
      const after = renderBlocks(blocks);
      this.assertFree(cur, after, opts, { blocks: { before, after: blocks } });

      return after;
    });
    this.orm
      .update(artifacts)
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, title: nameAfterEdit(cur, text), userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.keepUp(threadId, cur, text, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }
}
