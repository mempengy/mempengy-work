import { eq } from 'drizzle-orm';
import { artifacts } from './schema';
import type { Artifact, ArtifactKind } from '../shared/ipc';
import { memberIdOf, type Actor } from '../shared/actor';
import type { BlockWrite } from '../shared/block-write';
import { ArtifactReader } from './artifact-reads';
import { nameAfterEdit, type WriteOpts } from './artifact-rows';
import { followComments } from './comment-follow';
import { renderBlocks } from './doc-blocks';
import { splitBlocks } from '../shared/block-merge';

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

  protected changed(threadId: string, artifactId: number, version: number, actor: Actor) {
    this.onChange?.(threadId, artifactId, version, actor);
  }

  /** Moves what hangs on the blocks with them: the parts agents hold, and a document's comments. A failure with the comments never fails the write, which has been made. */
  protected keepUp(threadId: string, document: { id: number; kind: ArtifactKind }, opts: WriteOpts = {}) {
    if (document.kind !== 'doc') {
      return;
    }

    this.locks?.follow(threadId, document.id);

    try {
      const lost = followComments(this.orm, { threadId, docId: document.id }, this.blocks.list(document.id));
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

      return renderBlocks(this.blocks.apply(cur.id, operations, { revision, isLenient: true }));
    });
    const title = nameAfterEdit(cur, markdown);
    this.orm
      .update(artifacts)
      .set({ markdown, title, revision, ...this.edited('user'), userEdited: 1, actor: 'user' })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.keepUp(threadId, cur);
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, docId);
  }

  /** The user's whole text as a document, for an editor that cannot say which blocks it holds: every block is new. Like `saveBlocks`, one snapshot. */
  protected saveWholeText(threadId: string, cur: Artifact, markdown: string): Artifact | null {
    const pieces = splitBlocks(markdown);
    const revision = cur.revision + 1;
    const text = renderBlocks(pieces);
    this.orm.transaction(() => {
      if (this.orm.select({ edited: artifacts.userEdited }).from(artifacts).where(eq(artifacts.id, cur.id)).get()?.edited === 0) {
        this.snapshot(cur);
      }

      this.blocks.replaceWith(cur.id, pieces, revision);
      this.orm
        .update(artifacts)
        .set({ markdown: text, title: nameAfterEdit(cur, text), revision, ...this.edited('user'), userEdited: 1, actor: 'user' })
        .where(eq(artifacts.id, cur.id))
        .run();
    });
    this.keepUp(threadId, cur);
    this.changed(threadId, cur.id, cur.version, 'user');

    return this.get(threadId, cur.id);
  }

  /**
   * An agent's change as operations on blocks, by ID, written as one new version. A block another actor holds, or the user is typing in,
   * refuses the whole write, as does a block that changed after `baseRevision`. Other blocks may have changed freely.
   */
  applyBlocks(threadId: string, docId: number | undefined, operations: BlockWrite[], opts: WriteOpts = {}): Artifact {
    return this.applyOperations(threadId, this.need(threadId, docId), { operations }, opts);
  }

  /** `applyBlocks` for a change the store makes itself, which may also set the name or be a rename. */
  protected applyOperations(
    threadId: string,
    cur: Artifact,
    { operations, title, isRename }: { operations: BlockWrite[]; title?: string; isRename?: boolean },
    opts: WriteOpts
  ): Artifact {
    if (cur.kind !== 'doc') {
      throw new Error(`#${cur.id} is not a document, so it has no blocks.`);
    }

    if (opts.baseRevision !== undefined && opts.baseRevision > cur.revision) {
      throw new Error(`Revision ${opts.baseRevision} of #${cur.id} does not exist; it is at revision ${cur.revision}. Call artifact_read.`);
    }

    const next = { version: cur.version + 1, revision: cur.revision + 1, actor: opts.actor ?? 'persona' };
    const text = this.orm.transaction(() => {
      this.snapshot(cur);
      const before = this.blocks.list(cur.id);
      const blocks = this.blocks.apply(cur.id, operations, { baseRevision: opts.baseRevision, revision: next.revision });
      const after = renderBlocks(blocks);
      this.assertFree(cur, after, opts, { isRename, blocks: { before, after: blocks } });

      return after;
    });
    this.orm
      .update(artifacts)
      .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, title: title ?? nameAfterEdit(cur, text), userEdited: 0 })
      .where(eq(artifacts.id, cur.id))
      .run();
    this.keepUp(threadId, cur, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }

  /**
   * Swaps every block of a document for `pieces`, as one new version: a whole text written, or a version brought back (its pieces
   * carry the IDs they had). Pieces without an ID are new blocks. Nothing is matched with the old blocks, so holding any of them refuses it.
   */
  protected swapBlocks(
    threadId: string,
    cur: Artifact,
    { pieces, title }: { pieces: { id?: string; text: string; tight: boolean }[]; title?: string },
    opts: WriteOpts
  ): Artifact {
    const next = { version: cur.version + 1, revision: cur.revision + 1, actor: opts.actor ?? 'persona' };
    const text = renderBlocks(pieces);
    const name = title ?? nameAfterEdit(cur, text);
    this.assertFree(cur, text, opts, {
      blocks: { before: this.blocks.list(cur.id), after: pieces.map((piece, i) => ({ id: piece.id ?? `new:${i}`, text: piece.text })) }
    });
    this.orm.transaction(() => {
      this.snapshot(cur);
      this.blocks.replaceWith(cur.id, pieces, next.revision);
      this.orm
        .update(artifacts)
        .set({ ...next, title: name, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, userEdited: 0 })
        .where(eq(artifacts.id, cur.id))
        .run();
    });
    this.keepUp(threadId, cur, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return this.get(threadId, cur.id)!;
  }
}
