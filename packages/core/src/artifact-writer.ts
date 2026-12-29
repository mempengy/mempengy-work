import type { Artifact } from '@mempengy/shared/ipc';
import { agentIdOf, type Actor } from '@mempengy/shared/actor';
import type { BlockWrite } from '@mempengy/shared/block-write';
import { ArtifactReader, toWholeArtifact } from './artifact-reads';
import { nameAfterEdit, type WriteOpts } from './artifact-rows';
import type { LostComment } from './comment-follow';
import type { ArtifactChange, StoredArtifact } from './data/types';
import { applyBlockWrites, blocksOfPieces, renderBlocks } from './doc-blocks';

/** A change that was saved: the artifact as it was, as it is now, and the open comments whose words it took away. */
export interface Committed {
  before: StoredArtifact;
  saved: { artifact: StoredArtifact; lost: LostComment[] } | null;
}

/** Saves that may be overtaken by another save before this one gives up. */
const SAVE_ATTEMPTS = 50;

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

  /** What says a change was made now, and by whom. */
  protected edited(actor: Actor) {
    return { updatedAt: Date.now(), editor: actor, editorName: this.nameFor(actor) };
  }

  /** Who a new artifact is by. */
  protected born(opts: WriteOpts) {
    const actor = opts.actor ?? 'persona';
    const author = opts.author ?? actor;

    return { actor, author, authorName: this.nameFor(author), ...this.edited(actor) };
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

  /**
   * Works out a change from the artifact as it is now and saves it, working it out again when someone else saved first. A plan
   * that returns null leaves the artifact as it is. Null when the chat has no such artifact.
   */
  protected async commit(
    threadId: string,
    docId: number,
    plan: (current: StoredArtifact) => ArtifactChange | null | Promise<ArtifactChange | null>
  ): Promise<Committed | null> {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
      const before = await this.stored(threadId, docId);
      if (!before) {
        return null;
      }

      const change = await plan(before);
      if (!change) {
        return { before, saved: null };
      }

      const { version, revision } = before.artifact;
      const outcome = await this.kept.save(threadId, docId, { version, revision, fileKey: before.fileKey }, change);
      if (outcome.isSaved) {
        return { before, saved: outcome };
      }
    }

    throw new Error(`#${docId} kept changing while it was being saved. Read it again and make your change again.`);
  }

  /** Moves the parts agents hold with a document's blocks, and tells the writer of the comments that lost their words. */
  protected async keepUp(threadId: string, { before, saved }: Committed, opts: WriteOpts = {}): Promise<void> {
    if (before.artifact.kind !== 'doc') {
      return;
    }

    await this.locks?.follow(threadId, before.artifact.id);
    if (saved?.lost.length) {
      opts.onLost?.(saved.lost);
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
      const committed = await this.commit(threadId, docId, ({ artifact, blocks: before, isUserEdited }) => {
        if (artifact.kind !== 'doc') {
          return null;
        }

        const revision = artifact.revision + 1;
        const blocks = applyBlockWrites(before, operations, { revision, isLenient: true });

        return {
          set: { title: nameAfterEdit(artifact, renderBlocks(blocks)), revision, ...this.edited('user'), isUserEdited: true, actor: 'user' },
          blocks,
          isSnapshot: !isUserEdited
        };
      });
      if (!committed?.saved) {
        return null;
      }

      await this.keepUp(threadId, committed);
      this.changed(threadId, docId, committed.before.artifact.version, 'user');

      return toWholeArtifact(committed.saved.artifact);
    });
  }

  /**
   * An agent's change as operations on blocks, by ID, written as one new version. A block another actor holds, or the user is typing in,
   * refuses the whole write, as does a block that changed after `baseRevision`. Other blocks may have changed freely.
   */
  async applyBlocks(threadId: string, docId: number | undefined, operations: BlockWrite[], opts: WriteOpts = {}): Promise<Artifact> {
    const { artifact } = await this.needStored(threadId, docId);

    return this.serialWrite(artifact.id, async () => {
      const committed = await this.commit(threadId, artifact.id, async (current) => {
        const { artifact: fresh, blocks: before } = current;
        if (fresh.kind !== 'doc') {
          throw new Error(`#${fresh.id} is not a document, so it has no blocks.`);
        }

        if (opts.baseRevision !== undefined && opts.baseRevision > fresh.revision) {
          throw new Error(`Revision ${opts.baseRevision} of #${fresh.id} does not exist; it is at revision ${fresh.revision}. Call artifact_read.`);
        }

        const next = { version: fresh.version + 1, revision: fresh.revision + 1, actor: opts.actor ?? 'persona' };
        const blocks = applyBlockWrites(before, operations, { baseRevision: opts.baseRevision, revision: next.revision });
        const text = renderBlocks(blocks);
        await this.assertFree(fresh, text, opts, { blocks: { before, after: blocks } });

        return {
          set: { ...next, ...this.edited(next.actor), ...this.reauthored(opts), title: nameAfterEdit(fresh, text), isUserEdited: false },
          blocks,
          isSnapshot: true
        };
      });

      return this.written(threadId, artifact.id, committed, opts);
    });
  }

  /** What follows an agent's write that made a new version. */
  protected async written(threadId: string, docId: number, committed: Committed | null, opts: WriteOpts): Promise<Artifact> {
    if (!committed?.saved) {
      return this.need(threadId, docId);
    }

    await this.keepUp(threadId, committed, opts);
    const { artifact } = committed.saved.artifact;
    this.changed(threadId, docId, artifact.version, artifact.actor);

    return toWholeArtifact(committed.saved.artifact);
  }

  /**
   * Swaps every block of a document for new pieces, as one new version: a whole text written, or a version brought back (its pieces
   * carry the IDs they had). Pieces without an ID are new blocks. Nothing is matched with the old blocks, so holding any of them refuses it.
   */
  protected async swapBlocks(
    threadId: string,
    docId: number,
    plan: (current: StoredArtifact) => { pieces: { id?: string; text: string; tight: boolean }[]; title?: string },
    opts: WriteOpts
  ): Promise<Artifact> {
    const committed = await this.commit(threadId, docId, async (current) => {
      const { artifact } = current;
      const { pieces, title } = plan(current);
      const next = { version: artifact.version + 1, revision: artifact.revision + 1, actor: opts.actor ?? 'persona' };
      const blocks = blocksOfPieces(pieces, next.revision);
      const text = renderBlocks(blocks);
      await this.assertFree(artifact, text, opts, {
        blocks: { before: current.blocks, after: pieces.map((piece, i) => ({ id: piece.id ?? `new:${i}`, text: piece.text })) }
      });

      return {
        set: { ...next, title: title ?? nameAfterEdit(artifact, text), ...this.edited(next.actor), ...this.reauthored(opts), isUserEdited: false },
        blocks,
        isSnapshot: true
      };
    });

    return this.written(threadId, docId, committed, opts);
  }
}
