import { asc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { artifactBlocks } from './schema';
import { orm } from './migrations';
import { matchBlocks, type Identified } from '../shared/block-ids';
import { splitBlocks } from '../shared/block-merge';

/** The stored block IDs of documents. A document gets them when it is first needed, and keeps them in step from then on. */
export class BlockStore {
  private orm: ReturnType<typeof orm>;

  constructor(db: DatabaseSync) {
    this.orm = orm(db);
  }

  private stored(artifactId: number) {
    return this.orm.select().from(artifactBlocks).where(eq(artifactBlocks.artifactId, artifactId)).orderBy(asc(artifactBlocks.position)).all();
  }

  /** The blocks as last stored. */
  list(artifactId: number): Identified[] {
    return this.stored(artifactId).map(({ id, text }) => ({ id, text }));
  }

  /** The blocks `markdown` would have, without storing anything. A new block has an ID below zero. */
  preview(artifactId: number, markdown: string): Identified[] {
    const texts = splitBlocks(markdown).map((block) => block.text);
    const kept = matchBlocks(this.stored(artifactId), texts);

    return texts.map((text, i) => ({ id: kept[i] ?? -(i + 1), text }));
  }

  /** Brings the stored blocks up to date with `markdown`, and returns them. */
  sync(artifactId: number, markdown: string): Identified[] {
    const rows = this.stored(artifactId);
    const texts = splitBlocks(markdown).map((block) => block.text);
    if (rows.length === texts.length && rows.every((row, i) => row.text === texts[i])) {
      return rows.map(({ id, text }) => ({ id, text }));
    }

    const kept = matchBlocks(rows, texts);
    const gone = new Set(rows.map((row) => row.id));

    return this.orm.transaction((transaction) => {
      const blocks = texts.map((text, position) => {
        const id = kept[position];
        if (id === null) {
          const made = transaction.insert(artifactBlocks).values({ artifactId, position, text }).returning({ id: artifactBlocks.id }).get();

          return { id: made.id, text };
        }

        gone.delete(id);
        transaction.update(artifactBlocks).set({ position, text }).where(eq(artifactBlocks.id, id)).run();

        return { id, text };
      });
      for (const id of gone) {
        transaction.delete(artifactBlocks).where(eq(artifactBlocks.id, id)).run();
      }

      return blocks;
    });
  }
}
