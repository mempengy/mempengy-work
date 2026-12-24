import { followPin, pinAt, type DeckPage, type Point, type SlidePin, type SlideSpotPick } from '../shared/slide-pin';
import { copy } from '../themes/active';
import { withDeckPages } from './agent/office/slide-map';
import type { ArtifactStore } from './artifacts';
import type { CommentStore } from './comments';
import type { LostComment } from './comment-follow';

/** The pin for a place the user picked, read from the file as it is stored. */
export async function pinFor(
  files: Pick<ArtifactStore, 'getBytes'>,
  threadId: string,
  docId: number,
  { slide, at }: SlideSpotPick
): Promise<SlidePin | undefined> {
  const bytes = files.getBytes(threadId, docId);

  return bytes ? withDeckPages(bytes, (pages) => (pages[slide - 1] ? pinAt(pages[slide - 1], at) : undefined)) : undefined;
}

/** A deck as it was and as it is now written. */
export interface DeckWrite {
  threadId: string;
  docId: number;
  before: Uint8Array;
  after: Uint8Array;
}

/** A slide comment made before pins carries only the number its slide had. */
async function adopt(before: Uint8Array, quotes: string[]): Promise<(SlidePin | undefined)[]> {
  const numbers = quotes.map((quote) => Number(/^Slide (\d+)$/.exec(quote)?.[1]));

  return withDeckPages(before, (pages) => numbers.map((number) => (pages[number - 1] ? { slide: pages[number - 1].key } : undefined)));
}

/**
 * Keeps each comment of a presentation on its slide and shape when the file changes, whoever changed it. Reading a deck takes a
 * moment, so the writes of one file are followed one after another, and `settled` waits for them.
 */
export class PinFollower {
  private queues = new Map<string, Promise<void>>();
  /** Open comments that lost their target and have not been reported yet. */
  private lost = new Map<string, LostComment[]>();

  constructor(
    private readonly comments: Pick<CommentStore, 'list' | 'setPin'>,
    private readonly onMoved: (threadId: string, docId: number) => void
  ) {}

  follow(write: DeckWrite): void {
    const key = `${write.threadId}:${write.docId}`;
    const next = (this.queues.get(key) ?? Promise.resolve())
      .then(() => this.move(write, key))
      // A failure with the comments never fails the write, which has been made.
      .catch((e) => console.error('Could not move the comments with the slides', e));
    this.queues.set(key, next);
  }

  /** A comment's slide, and where on it its puck stands. Null for one that points at no spot there. */
  spotOf(threadId: string, docId: number, commentId: number): { slide: number; at: Point } | null {
    const comment = this.threads({ threadId, docId }).find((candidate) => candidate.id === commentId);
    const slide = Number(/^Slide (\d+)$/.exec(comment?.quote ?? '')?.[1]);
    const at = comment?.pin?.lost === 'slide' ? undefined : comment?.pin?.at;

    return slide && at ? { slide, at } : null;
  }

  /** Once every write so far is followed: the comments that lost their target since the last call. */
  async settled(threadId: string, docId: number): Promise<LostComment[]> {
    const key = `${threadId}:${docId}`;
    await this.queues.get(key);
    const lost = this.lost.get(key) ?? [];
    this.lost.delete(key);

    return lost;
  }

  private threads = ({ threadId, docId }: Pick<DeckWrite, 'threadId' | 'docId'>) =>
    this.comments.list(threadId, docId).filter((comment) => comment.parentId === null);

  private async move(write: DeckWrite, key: string) {
    const threads = this.threads(write);
    if (!threads.length) {
      return;
    }

    const unpinned = threads.filter((comment) => !comment.pin);
    if (unpinned.length) {
      const adopted = await adopt(
        write.before,
        unpinned.map((comment) => comment.quote)
      );
      unpinned.forEach((comment, i) => adopted[i] && this.comments.setPin(write.threadId, comment.id, adopted[i]));
    }

    await withDeckPages(write.after, (pages) => this.match(write, key, pages));
  }

  private match(write: DeckWrite, key: string, pages: DeckPage[]) {
    let isMoved = false;
    for (const comment of this.threads(write)) {
      if (!comment.pin) {
        continue;
      }

      const { pin, number } = followPin(comment.pin, pages);
      const quote = number ? copy.editor.slides.slideN(number) : comment.quote;
      if (quote === comment.quote && JSON.stringify(pin) === JSON.stringify(comment.pin)) {
        continue;
      }

      if (pin.lost && !comment.pin.lost && !comment.resolved) {
        this.lost.set(key, [...(this.lost.get(key) ?? []), { id: comment.id, quote }]);
      }

      this.comments.setPin(write.threadId, comment.id, pin, quote);
      isMoved = true;
    }

    if (isMoved) {
      this.onMoved(write.threadId, write.docId);
    }
  }
}
