import { rangesFor } from './ranges';
import type { Picked } from './use-selection-tracking';
import type { Comment } from '../../../../shared/ipc';

/** A commented passage under the pointer, and every open thread on the words there. */
export interface HoveredPassage extends Picked {
  threadIds: number[];
}

type Point = { clientX: number; clientY: number };

export const isOver = (range: Range, { clientX, clientY }: Point) =>
  [...range.getClientRects()].some((rect) => clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom);

/** The whole of a quote that may be in several pieces, one per line. */
function span(ranges: Range[]): Range {
  const range = ranges[0].cloneRange();
  const last = ranges[ranges.length - 1];
  range.setEnd(last.endContainer, last.endOffset);

  return range;
}

/** The highlights are painted, not elements of the page, so which one is at a point is worked out from where their words are. */
export function passageAt(root: HTMLElement, point: Point, comments: Comment[]): HoveredPassage | null {
  const found = comments
    .filter((comment) => comment.parentId === null && !comment.resolved)
    .map((comment) => ({ comment, ranges: rangesFor(root, comment) }))
    .filter(({ ranges }) => ranges.some((range) => isOver(range, point)));
  if (!found.length) {
    return null;
  }

  return { threadIds: found.map(({ comment }) => comment.id), quote: found[0].comment.quote, range: span(found[0].ranges) };
}
