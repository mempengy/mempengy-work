import type { BlockStore } from './artifact-blocks';
import { excerptOf, type Identified } from '../shared/block-ids';
import { loose } from '../shared/block-merge';
import type { CursorBlock } from '../shared/cursor-block';

/** How long the block with the cursor stays the user's after their last typing. */
export const CURSOR_HOLD_MS = 60_000;

interface Hold extends CursorBlock {
  /** The stored block it was last found to be; null while its text is not saved. */
  blockId: number | null;
  expiresAt: number;
}

const blockFor = (blocks: Identified[], { text, nth }: CursorBlock) => blocks.filter((block) => loose(block.text) === loose(text))[nth];

/** The block of each document the user's cursor is in. It lives only as long as the app runs. */
export class CursorHolds {
  private readonly holds = new Map<number, Hold>();

  constructor(
    private readonly blocks: BlockStore,
    private readonly now: () => number
  ) {}

  /** Where the cursor is now; null when it has left. `markdown` is the document as stored. */
  set(artifactId: number, cursor: CursorBlock | null, markdown: string) {
    if (!cursor) {
      this.holds.delete(artifactId);

      return;
    }

    const previous = this.holds.get(artifactId);
    const found = blockFor(this.blocks.sync(artifactId, markdown), cursor);
    // Text typed since the last save is not found: the block it started in is still the one.
    const blockId = found?.id ?? (previous?.key === cursor.key ? previous.blockId : null);
    this.holds.set(artifactId, { ...cursor, blockId, expiresAt: this.now() + CURSOR_HOLD_MS });
  }

  /** Throws when a rewrite changes or removes the block being typed in. */
  assertFree(artifactId: number, before: string, after: string) {
    const hold = this.holds.get(artifactId);
    if (!hold || hold.expiresAt <= this.now()) {
      return;
    }

    const old = this.blocks.sync(artifactId, before);
    const held = blockFor(old, hold) ?? old.find((block) => block.id === hold.blockId);
    if (!held) {
      return;
    }

    const next = this.blocks.preview(artifactId, after).find((block) => block.id === held.id);
    if (!next || loose(next.text) !== loose(held.text)) {
      throw new Error(
        `The user is editing this block of #${artifactId} ("${excerptOf(held.text)}"), so nothing was changed. Change other blocks, leave a comment with the artifact_comment_add tool, or try again later.`
      );
    }
  }
}
