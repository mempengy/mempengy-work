import { type Comment } from '@mempengy/shared/feature-api/shared';
import { ninthOf, type Point, type SlidePin } from '@mempengy/shared/features/office/common/slide-pin';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

/** The words the screen uses for where a comment points, and the numbers on the pucks. */

/** Where a comment on a slide points; the app keeps it as the opaque anchor it is. */
export const pinOf = ({ pin }: Pick<Comment, 'pin'>): SlidePin | null => (pin as SlidePin | null) ?? null;

/** 0 for a comment whose slide is gone. */
export const slideOf = (comment: Comment): number => (pinOf(comment)?.lost === 'slide' ? 0 : Number(/^Slide (\d+)/.exec(comment.quote)?.[1] ?? 0));

export function placeOf(at: Point): string {
  const [row, column] = ninthOf(at);

  return officeCopy.pin.places[row][column];
}

/** What a thread says it is about, under its slide's heading. */
export function pinLabel(comment: Comment): string {
  const { quote } = comment;
  const pin = pinOf(comment);
  if (pin?.lost === 'slide') {
    return quote;
  }

  if (!pin?.at) {
    return officeCopy.slides.wholeSlide;
  }

  if (pin.lost) {
    return officeCopy.slides.shapeRemoved(placeOf(pin.at));
  }

  return pin.shape?.text || placeOf(pin.at);
}

/** Open pinned comments are numbered in the order they were made. */
export function puckNumbers(comments: Comment[]): Map<number, number> {
  const pinned = comments.filter((comment) => comment.parentId === null && !comment.resolved && pinOf(comment)?.at && slideOf(comment));

  return new Map(pinned.sort((first, second) => first.id - second.id).map((comment, i) => [comment.id, i + 1]));
}
