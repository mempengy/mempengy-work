// What a pin is in words: what the model reads, under a comment it is asked about or lists.
import { copy } from '../themes/active';
import { ninthOf, type Point, type SlidePin } from './slide-pin';

const place = (at: Point) => {
  const [row, column] = ninthOf(at);

  return copy.editor.comments.pin.places[row][column];
};

/** The line saying where a comment points; empty for a comment on a whole slide that is still there. */
export function pinLine({ at, shape, lost }: SlidePin): string {
  const words = copy.editor.comments.pin;
  if (lost === 'slide') {
    return words.slideRemoved;
  }

  if (!at) {
    return '';
  }

  if (lost === 'shape') {
    return words.removed(place(at));
  }

  if (!shape) {
    return words.empty(place(at));
  }

  return `${words.shape(shape.ref, shape.name, place(shape.at))}${shape.text ? words.paragraph(shape.text) : ''}.`;
}
