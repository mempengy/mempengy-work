import { randomBytes } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { docBlockVersions, docBlocks } from './schema';
import { orm } from './migrations';
import { matchBlocks } from '../shared/block-ids';
import { joinBlocks, splitBlocks } from '../shared/block-merge';
import { positionBetween, positionsBetween } from '../shared/position-keys';

type Transaction = Parameters<Parameters<ReturnType<typeof orm>['transaction']>[0]>[0];

/** A block of a document as stored. */
export interface StoredBlock {
  id: string;
  position: string;
  text: string;
  tight: boolean;
  /** The artifact revision whose change last touched the block's text. */
  changedIn: number;
}

/** One change to a document's blocks, naming the block by ID. `after` is the block to go below, or null for the top. */
export type BlockWrite =
  | { kind: 'insert'; id?: string; after: string | null; text: string; tight?: boolean }
  | { kind: 'update'; id: string; text: string; tight?: boolean }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; after: string | null };

export interface ApplyOptions {
  /** The revision the writer read. An update, delete or move of a block that changed after it is refused. */
  baseRevision?: number;
  /** The revision this write becomes. */
  revision: number;
  /** Whether another actor holds the block, so this write must not touch it. */
  isHeld?: (id: string) => boolean;
}

/** A block operation was refused: the block changed since the writer read it, is held, or is not there. */
export class BlockRefusal extends Error {
  constructor(
    readonly reason: 'stale' | 'held' | 'missing' | 'taken',
    readonly blockId: string,
    message: string
  ) {
    super(message);
  }
}

/** A block ID for a block made by the store. The editor makes its own the same way: random, so that two writers never pick one twice. */
export const newBlockId = (): string => randomBytes(9).toString('base64url');

/** The Markdown of a list of blocks, the way a document is read: blocks joined, and a newline at the end. */
export const renderBlocks = (blocks: Pick<StoredBlock, 'text' | 'tight'>[]): string => (blocks.length ? `${joinBlocks(blocks)}\n` : '');

/** The blocks of documents: what they hold, who changed them last, and the copies kept as versions. */
export class DocBlockStore {
  private orm: ReturnType<typeof orm>;

  constructor(private readonly db: DatabaseSync) {
    this.orm = orm(db);
  }

  /** Runs `work` as one change. Inside a transaction already open (a write that also stores the artifact), it is part of that one. */
  private atomic<Result>(work: (transaction: Transaction) => Result): Result {
    return this.db.isTransaction ? work(this.orm as unknown as Transaction) : (this.orm.transaction(work as (transaction: Transaction) => never) as Result);
  }

  /** The blocks in order. */
  list(artifactId: number): StoredBlock[] {
    return this.orm
      .select({ id: docBlocks.id, position: docBlocks.position, text: docBlocks.text, tight: docBlocks.tight, changedIn: docBlocks.changedIn })
      .from(docBlocks)
      .where(eq(docBlocks.artifactId, artifactId))
      .orderBy(asc(docBlocks.position))
      .all();
  }

  /** The document as Markdown. */
  render(artifactId: number): string {
    return renderBlocks(this.list(artifactId));
  }

  /**
   * Replaces the whole document with `markdown`. Blocks that go on keep their IDs (the guess `matchBlocks` makes); the rest get new
   * ones. Only blocks whose text changed, or that are new, are marked as changed in `revision`.
   */
  replaceAll(artifactId: number, markdown: string, revision: number): StoredBlock[] {
    const old = this.list(artifactId);
    const incoming = splitBlocks(markdown);
    const kept = matchBlocks(
      old.map((block, i) => ({ id: i, text: block.text })),
      incoming.map((block) => block.text)
    );

    return this.atomic((transaction) => {
      const next: StoredBlock[] = [];
      const gone = new Set(old.map((block) => block.id));
      let previous: string | null = null;
      incoming.forEach((block, i) => {
        const before = kept[i] === null ? undefined : old[kept[i]!];
        // A block keeps its place while the places of the blocks kept so far still rise.
        let position = before && (previous === null || before.position > previous) ? before.position : null;
        if (position === null) {
          const upper = kept
            .slice(i + 1)
            .map((index) => (index === null ? undefined : old[index]?.position))
            .find((candidate) => candidate !== undefined && (previous === null || candidate > previous));
          position = positionBetween(previous, upper ?? null);
        }

        const id = before?.id ?? newBlockId();
        gone.delete(id);
        const changedIn = before && before.text === block.text ? before.changedIn : revision;
        const row = { id, position, text: block.text, tight: block.tight, changedIn };
        if (!before) {
          transaction
            .insert(docBlocks)
            .values({ ...row, artifactId })
            .run();
        } else if (before.position !== position || before.text !== block.text || before.tight !== block.tight) {
          transaction.update(docBlocks).set(row).where(eq(docBlocks.id, id)).run();
        }

        next.push(row);
        previous = position;
      });
      for (const id of gone) {
        transaction.delete(docBlocks).where(eq(docBlocks.id, id)).run();
      }

      return next;
    });
  }

  /**
   * Applies operations in order, as one change. If any is refused, none is applied. A block that is held by another actor, or that
   * changed after `baseVersion`, refuses an update, delete or move; a block other than those can change freely.
   */
  apply(artifactId: number, operations: BlockWrite[], { baseRevision, revision, isHeld }: ApplyOptions): StoredBlock[] {
    return this.atomic((transaction) => {
      const blocks = this.list(artifactId);
      const byId = new Map(blocks.map((block) => [block.id, block]));
      const need = (id: string, touches: boolean): StoredBlock => {
        const block = byId.get(id);
        if (!block) {
          throw new BlockRefusal('missing', id, `There is no block ${id}.`);
        }

        if (touches && isHeld?.(id)) {
          throw new BlockRefusal('held', id, `Block ${id} is held by someone else.`);
        }

        if (touches && baseRevision !== undefined && block.changedIn > baseRevision) {
          throw new BlockRefusal(
            'stale',
            id,
            `Block ${id} changed in revision ${block.changedIn}, after the revision ${baseRevision} you read. Call artifact_read and make your change again on the current text.`
          );
        }

        return block;
      };

      /** The position for a block that goes below `after`, before whatever is there now. */
      const placeAfter = (after: string | null, skipping: string | null): string => {
        const order = [...byId.values()].sort((first, second) => (first.position < second.position ? -1 : 1)).filter((block) => block.id !== skipping);
        const index = after === null ? -1 : order.findIndex((block) => block.id === after);
        if (after !== null && index < 0) {
          throw new BlockRefusal('missing', after, `There is no block ${after} to go below.`);
        }

        return positionBetween(order[index]?.position ?? null, order[index + 1]?.position ?? null);
      };

      for (const operation of operations) {
        if (operation.kind === 'insert') {
          const id = operation.id ?? newBlockId();
          if (byId.has(id)) {
            throw new BlockRefusal('taken', id, `Block ${id} is already there.`);
          }

          if (operation.after !== null) {
            need(operation.after, false);
          }

          const row = { id, position: placeAfter(operation.after, null), text: operation.text, tight: operation.tight ?? false, changedIn: revision };
          transaction
            .insert(docBlocks)
            .values({ ...row, artifactId })
            .run();
          byId.set(id, row);
        } else if (operation.kind === 'update') {
          const block = need(operation.id, true);
          const row = { ...block, text: operation.text, tight: operation.tight ?? block.tight, changedIn: revision };
          transaction.update(docBlocks).set(row).where(eq(docBlocks.id, block.id)).run();
          byId.set(block.id, row);
        } else if (operation.kind === 'delete') {
          need(operation.id, true);
          transaction.delete(docBlocks).where(eq(docBlocks.id, operation.id)).run();
          byId.delete(operation.id);
        } else {
          const block = need(operation.id, true);
          const row = { ...block, position: placeAfter(operation.after, block.id) };
          transaction.update(docBlocks).set({ position: row.position }).where(eq(docBlocks.id, block.id)).run();
          byId.set(block.id, row);
        }
      }

      return [...byId.values()].sort((first, second) => (first.position < second.position ? -1 : 1));
    });
  }

  /** Keeps a copy of the block list as it stands, as the content of the version row `versionId`. */
  snapshot(artifactId: number, versionId: number): void {
    const blocks = this.list(artifactId);
    if (!blocks.length) {
      return;
    }

    this.orm
      .insert(docBlockVersions)
      .values(blocks.map((block, position) => ({ versionId, blockId: block.id, position, text: block.text, tight: block.tight })))
      .run();
  }

  /** The blocks a version held, in order. */
  versionBlocks(versionId: number): Pick<StoredBlock, 'id' | 'text' | 'tight'>[] {
    return this.orm
      .select({ id: docBlockVersions.blockId, text: docBlockVersions.text, tight: docBlockVersions.tight })
      .from(docBlockVersions)
      .where(eq(docBlockVersions.versionId, versionId))
      .orderBy(asc(docBlockVersions.position))
      .all();
  }

  /** Brings a version's blocks back with the IDs they had. Blocks made since are removed. */
  restore(artifactId: number, versionId: number, revision: number): StoredBlock[] {
    const saved = this.versionBlocks(versionId);
    const positions = positionsBetween(null, null, saved.length);

    return this.atomic((transaction) => {
      transaction.delete(docBlocks).where(eq(docBlocks.artifactId, artifactId)).run();
      const restored = saved.map((block, i) => ({ id: block.id, position: positions[i], text: block.text, tight: block.tight, changedIn: revision }));
      if (restored.length) {
        transaction
          .insert(docBlocks)
          .values(restored.map((row) => ({ ...row, artifactId })))
          .run();
      }

      return restored;
    });
  }

  /** Takes away every block of a document, for an artifact that is not a document (any more). */
  clear(artifactId: number): void {
    this.orm.delete(docBlocks).where(eq(docBlocks.artifactId, artifactId)).run();
  }

  /** The block with this ID, if it is in the document. */
  find(artifactId: number, id: string): StoredBlock | undefined {
    return this.orm
      .select({ id: docBlocks.id, position: docBlocks.position, text: docBlocks.text, tight: docBlocks.tight, changedIn: docBlocks.changedIn })
      .from(docBlocks)
      .where(and(eq(docBlocks.artifactId, artifactId), eq(docBlocks.id, id)))
      .get();
  }
}
