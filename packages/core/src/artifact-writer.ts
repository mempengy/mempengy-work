import type { Artifact, ArtifactKind } from '@mempengy/shared/ipc';
import { agentIdOf, type Actor } from '@mempengy/shared/actor';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { ArtifactReader } from './artifact-reads';
import { nameAfterEdit, type WriteOpts } from './artifact-rows';
import { followComments } from './comment-follow';
import { renderBlocks } from './doc-blocks';

/** The parts of writing a document that every kind of write shares, and the two writes that name blocks by ID. */
export class ArtifactWriter extends ArtifactReader {
  private readonly writeChains = new Map<number, Promise<unknown>>();

  /** Serialize concurrent async writes to the same artifact so snapshot/block/assertFree never interleave. */
  protected serialWrite<Result>(artifactId: number, fn: () => Promise<Result>): Promise<Result> {
    const prev = this.writeChains.get(artifactId) ?? Promise.resolve();
    const next = prev.then(fn, fn).finally(() => {
      if (this.writeChains.get(artifactId) === next) {
        this.writeChains.delete(artifactId);
      }
    });
    this.writeChains.set(artifactId, next);

    return next;
  }

  protected nameFor(actor: Actor): string | null {
    return (agentIdOf(actor) && this.people?.nameOf(actor)) || null;
  }

  /** The columns that say a change was made now, and by whom. */
  protected edited(actor: Actor) {
    return { updated_at: Date.now(), editor: actor, editor_name: this.nameFor(actor) };
  }

  /** The columns of a new artifact. */
  protected born(opts: WriteOpts) {
    const actor = opts.actor ?? 'persona';
    const author = opts.author ?? actor;
    const edited = this.edited(actor);

    return { actor, author, author_name: this.nameFor(author), created_at: edited.updated_at, ...edited };
  }

  protected reauthored(opts: WriteOpts) {
    if (!opts.reauthor) {
      return {};
    }

    const author = opts.author ?? opts.actor ?? 'persona';

    return { author, author_name: this.nameFor(author) };
  }

  protected changed(threadId: string, artifactId: number, version: number, actor: Actor) {
    this.onChange?.(threadId, artifactId, version, actor);
  }

  /** Moves what hangs on the blocks with them: the parts agents hold, and a document's comments. A failure with the comments never fails the write, which has been made. */
  protected async keepUp(threadId: string, document: { id: number; kind: ArtifactKind }, opts: WriteOpts = {}): Promise<void> {
    if (document.kind !== 'doc') {
      return;
    }

    await this.locks?.follow(threadId, document.id);

    try {
      const lost = await followComments(this.db, { threadId, docId: document.id }, await this.blocks.list(document.id));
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
  async saveBlocks(threadId: string, docId: number, operations: BlockWrite[]): Promise<Artifact | null> {
    if (!operations.length) {
      return this.get(threadId, docId);
    }

    return this.serialWrite(docId, async () => {
      const cur = await this.get(threadId, docId);
      if (!cur || cur.kind !== 'doc') {
        return null;
      }

      const revision = cur.revision + 1;
      const row = await this.db.selectFrom('artifacts').select('user_edited').where('id', '=', cur.id).executeTakeFirst();
      if (row?.user_edited === 0) {
        await this.snapshot(cur);
      }

      const markdown = renderBlocks(await this.blocks.apply(cur.id, operations, { revision, isLenient: true }));
      const title = nameAfterEdit(cur, markdown);
      await this.db
        .updateTable('artifacts')
        .set({ markdown, title, revision, ...this.edited('user'), user_edited: 1, actor: 'user' })
        .where('id', '=', cur.id)
        .execute();
      await this.keepUp(threadId, cur);
      this.changed(threadId, cur.id, cur.version, 'user');

      return this.get(threadId, docId);
    });
  }

  /**
   * An agent's change as operations on blocks, by ID, written as one new version. A block another actor holds, or the user is typing in,
   * refuses the whole write, as does a block that changed after `baseRevision`. Other blocks may have changed freely.
   */
  async applyBlocks(threadId: string, docId: number | undefined, operations: BlockWrite[], opts: WriteOpts = {}): Promise<Artifact> {
    return this.applyOperations(threadId, await this.need(threadId, docId), { operations }, opts);
  }

  /** `applyBlocks` for a change the store makes itself, which may also set the name or be a rename. */
  protected async applyOperations(
    threadId: string,
    cur: Artifact,
    { operations, title, isRename }: { operations: BlockWrite[]; title?: string; isRename?: boolean },
    opts: WriteOpts
  ): Promise<Artifact> {
    return this.serialWrite(cur.id, async () => {
      const fresh = (await this.get(threadId, cur.id)) ?? cur;
      if (fresh.kind !== 'doc') {
        throw new Error(`#${fresh.id} is not a document, so it has no blocks.`);
      }

      if (opts.baseRevision !== undefined && opts.baseRevision > fresh.revision) {
        throw new Error(`Revision ${opts.baseRevision} of #${fresh.id} does not exist; it is at revision ${fresh.revision}. Call artifact_read.`);
      }

      const next = { version: fresh.version + 1, revision: fresh.revision + 1, actor: opts.actor ?? 'persona' };
      await this.snapshot(fresh);
      const before = await this.blocks.list(fresh.id);
      const blocks = await this.blocks.apply(fresh.id, operations, { baseRevision: opts.baseRevision, revision: next.revision });
      const text = renderBlocks(blocks);
      try {
        await this.assertFree(fresh, text, opts, { isRename, blocks: { before, after: blocks } });
      } catch (err) {
        // Restore previous blocks if lock/cursor guard rejects the change.
        await this.blocks.replaceWith(fresh.id, before, fresh.revision);
        throw err;
      }

      await this.db
        .updateTable('artifacts')
        .set({ ...next, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, title: title ?? nameAfterEdit(fresh, text), user_edited: 0 })
        .where('id', '=', fresh.id)
        .execute();
      await this.keepUp(threadId, fresh, opts);
      this.changed(threadId, fresh.id, next.version, next.actor);

      return (await this.get(threadId, fresh.id))!;
    });
  }

  /**
   * Swaps every block of a document for `pieces`, as one new version: a whole text written, or a version brought back (its pieces
   * carry the IDs they had). Pieces without an ID are new blocks. Nothing is matched with the old blocks, so holding any of them refuses it.
   */
  protected async swapBlocks(
    threadId: string,
    cur: Artifact,
    { pieces, title }: { pieces: { id?: string; text: string; tight: boolean }[]; title?: string },
    opts: WriteOpts
  ): Promise<Artifact> {
    const next = { version: cur.version + 1, revision: cur.revision + 1, actor: opts.actor ?? 'persona' };
    const text = renderBlocks(pieces);
    const name = title ?? nameAfterEdit(cur, text);
    await this.assertFree(cur, text, opts, {
      blocks: { before: await this.blocks.list(cur.id), after: pieces.map((piece, i) => ({ id: piece.id ?? `new:${i}`, text: piece.text })) }
    });
    await this.snapshot(cur);
    await this.blocks.replaceWith(cur.id, pieces, next.revision);
    await this.db
      .updateTable('artifacts')
      .set({ ...next, title: name, ...this.edited(next.actor), ...this.reauthored(opts), markdown: text, user_edited: 0 })
      .where('id', '=', cur.id)
      .execute();
    await this.keepUp(threadId, cur, opts);
    this.changed(threadId, cur.id, next.version, next.actor);

    return (await this.get(threadId, cur.id))!;
  }
}
