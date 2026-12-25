import type { Comment } from '../../../src/shared/ipc';
import { ninthOf, type Point } from '../../../src/shared/slide-pin';
import { copy } from '../../../src/themes/active';

/** The words the screen uses for where a comment points, and the numbers on the pucks. */

/** 0 for a comment whose slide is gone. */
export const slideOf = (comment: Comment): number => (comment.pin?.lost === 'slide' ? 0 : Number(/^Slide (\d+)/.exec(comment.quote)?.[1] ?? 0));

export function placeOf(at: Point): string {
  const [row, column] = ninthOf(at);

  return copy.editor.comments.pin.places[row][column];
}

/** What a thread says it is about, under its slide's heading. */
export function pinLabel({ pin, quote }: Comment): string {
  if (pin?.lost === 'slide') {
    return quote;
  }

  if (!pin?.at) {
    return copy.editor.slides.wholeSlide;
  }

  if (pin.lost) {
    return copy.editor.slides.shapeRemoved(placeOf(pin.at));
  }

  return pin.shape?.text || placeOf(pin.at);
}

/** Open pinned comments are numbered in the order they were made. */
export function puckNumbers(comments: Comment[]): Map<number, number> {
  const pinned = comments.filter((comment) => comment.parentId === null && !comment.resolved && comment.pin?.at && slideOf(comment));

  return new Map(pinned.sort((first, second) => first.id - second.id).map((comment, i) => [comment.id, i + 1]));
}
