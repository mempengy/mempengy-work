import { excerptOf, headingOf, type Identified } from '@mempengy/shared/block-ids';
import { loose } from '@mempengy/shared/block-merge';
import type { CursorBlock } from '@mempengy/shared/cursor-block';

/** How long the block with the cursor stays the user's after their last typing. */
export const CURSOR_HOLD_MS = 60_000;

interface Hold {
  key: string;
  /** The stored block it was last found to be; null while it is not saved. */
  blockId: string | null;
  expiresAt: number;
}

/** The block a cursor is in: the one with its ID, or for the title line the document's first heading. */
function blockFor(blocks: Identified[], { key }: CursorBlock): Identified | undefined {
  if (key === 'title') {
    return blocks.find((block) => headingOf(block.text)?.level === 1);
  }

  return blocks.find((block) => block.id === key);
}

/** The block of each document the user's cursor is in. It lives only as long as the app runs. */
export class CursorHolds {
  private readonly holds = new Map<number, Hold>();

  constructor(private readonly now: () => number) {}

  /** Where the cursor is now; null when it has left. `blocks` are the document's as stored. */
  set(artifactId: number, cursor: CursorBlock | null, blocks: Identified[]) {
    if (!cursor) {
      this.holds.delete(artifactId);

      return;
    }

    const previous = this.holds.get(artifactId);
    // A block typed into since the last save is not found: the block it started in is still the one.
    const blockId = blockFor(blocks, cursor)?.id ?? (previous?.key === cursor.key ? previous.blockId : null);
    this.holds.set(artifactId, { key: cursor.key, blockId, expiresAt: this.now() + CURSOR_HOLD_MS });
  }

  /** Throws when a change changes or removes the block being typed in. `before` and `after` are the blocks the change goes from and to. */
  assertFree(artifactId: number, before: Identified[], after: Identified[]) {
    const hold = this.holds.get(artifactId);
    if (!hold || hold.expiresAt <= this.now() || hold.blockId === null) {
      return;
    }

    const held = before.find((block) => block.id === hold.blockId);
    if (!held) {
      return;
    }

    const next = after.find((block) => block.id === held.id);
    if (!next || loose(next.text) !== loose(held.text)) {
      throw new Error(
        `The user is editing this block of #${artifactId} ("${excerptOf(held.text)}"), so nothing was changed. Change other blocks, leave a comment with the artifact_comment_add tool, or try again later.`
      );
    }
  }
}
