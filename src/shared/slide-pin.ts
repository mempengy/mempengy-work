/**
 * Where on a deck a comment points. A pin is kept against what lasts in the file: the slide's own number (not its position) and the
 * shape's. It is matched again after every change to the deck, so the words for it are always current.
 */
export interface Point {
  /** Fractions, from the left and from the top, of the slide or of a shape. */
  x: number;
  y: number;
}

export interface PinShape {
  /** The shape's id in the file. */
  id: number;
  /** The id the Office tools show and accept, as of the last match. */
  ref: string;
  name: string;
  /** The paragraph under the pin, empty when there is none. */
  text: string;
  /** Where the pin stands within the shape. */
  at: Point;
}

export interface SlidePin {
  /** The slide's own number in the file. */
  slide: number;
  /** Where on the slide; absent for a comment on the whole slide. */
  at?: Point;
  shape?: PinShape;
  /** What the pin pointed at and is no longer there. */
  lost?: 'shape' | 'slide';
}

/** A place picked on screen: the slide as the user counts it, and the point unless the whole slide is meant. */
export interface SlideSpotPick {
  slide: number;
  at?: Point;
}

export interface Box extends Point {
  width: number;
  height: number;
}

export interface SlideParagraph extends Box {
  text: string;
}

export interface SlideShapeBox extends Box {
  id: number;
  ref: string;
  name: string;
  paragraphs: SlideParagraph[];
}

export interface DeckPage {
  key: number;
  /** From 1, as the user counts slides. */
  number: number;
  /** Every shape, the topmost last. Laid out only when asked for. */
  shapes: () => SlideShapeBox[];
}

/** How much of a paragraph is kept and quoted to the model. */
const TEXT_LIMIT = 120;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

const holds = (box: Box, { x, y }: Point) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

const within = (box: Box, { x, y }: Point): Point => ({
  x: box.width ? clamp((x - box.x) / box.width) : 0,
  y: box.height ? clamp((y - box.y) / box.height) : 0
});

const pointIn = (box: Box, at: Point): Point => ({ x: clamp(box.x + at.x * box.width), y: clamp(box.y + at.y * box.height) });

const clip = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT);

/** A pin this far above or below a line, as a share of the slide, still means that line. */
const NEAR = 0.025;

/** The paragraph the point is level with, or all but level with. */
function paragraphAt(shape: SlideShapeBox, { y }: Point): string {
  const gap = (paragraph: SlideParagraph) => Math.max(paragraph.y - y, y - paragraph.y - paragraph.height, 0);
  const nearest = shape.paragraphs.filter((paragraph) => gap(paragraph) <= NEAR).sort((first, second) => gap(first) - gap(second))[0];

  return clip(nearest?.text ?? '');
}

function pinShape(shape: SlideShapeBox, point: Point, text = paragraphAt(shape, point)): PinShape {
  return { id: shape.id, ref: shape.ref, name: shape.name, text, at: within(shape, point) };
}

/** The pin for a point of a slide: on the topmost shape there, or on the empty slide. */
export function pinAt(page: DeckPage, at?: Point): SlidePin {
  if (!at) {
    return { slide: page.key };
  }

  const point = { x: clamp(at.x), y: clamp(at.y) };
  const shape = [...page.shapes()].reverse().find((candidate) => holds(candidate, point));

  return shape ? { slide: page.key, at: point, shape: pinShape(shape, point) } : { slide: page.key, at: point };
}

/** The pin an agent asks for by naming a shape and, within it, some words. Null when the slide has no such shape. */
export function pinOnShape(page: DeckPage, ref: string, words = ''): SlidePin | null {
  const shape = page.shapes().find((candidate) => candidate.ref === ref);
  if (!shape) {
    return null;
  }

  const wanted = clip(words).toLowerCase();
  const paragraph = wanted ? shape.paragraphs.find((candidate) => clip(candidate.text).toLowerCase().includes(wanted)) : undefined;
  const point = paragraph ? { x: paragraph.x + paragraph.width, y: paragraph.y + paragraph.height / 2 } : pointIn(shape, { x: 0.5, y: 0.5 });
  const pinned = pinShape(shape, point, paragraph ? clip(paragraph.text) : undefined);

  return { slide: page.key, at: pointIn(shape, pinned.at), shape: pinned };
}

const hasText = (shape: SlideShapeBox, text: string) => shape.paragraphs.some((paragraph) => clip(paragraph.text) === text);

/** The shape a pin was on. Its words count for more than its id, which a rebuilt slide gives to other shapes. */
function findShape(shapes: SlideShapeBox[], { id, name, text }: PinShape): SlideShapeBox | undefined {
  const sameId = shapes.find((shape) => shape.id === id);
  if (text) {
    if (sameId && hasText(sameId, text)) {
      return sameId;
    }

    const sameText = shapes.filter((shape) => hasText(shape, text));
    if (sameText.length === 1) {
      return sameText[0];
    }
  }

  return sameId?.name === name ? sameId : undefined;
}

/** Where a pin stands in the deck as it is now. A pin that lost its target keeps what it had, to find it again if it comes back. */
export function followPin(pin: SlidePin, pages: DeckPage[]): { pin: SlidePin; number?: number } {
  const page = pages.find((candidate) => candidate.key === pin.slide);
  if (!page) {
    return { pin: { ...pin, lost: 'slide' } };
  }

  const { lost: _lost, ...found } = pin;
  if (!found.shape) {
    return { pin: found, number: page.number };
  }

  const shape = findShape(page.shapes(), found.shape);
  if (!shape) {
    return { pin: { ...found, lost: 'shape' }, number: page.number };
  }

  const point = pointIn(shape, found.shape.at);
  // Words that are still there are kept; reworded ones are read again from under the pin.
  const text = found.shape.text && hasText(shape, found.shape.text) ? found.shape.text : paragraphAt(shape, point);

  return { pin: { ...found, at: point, shape: { ...found.shape, id: shape.id, ref: shape.ref, name: shape.name, text } }, number: page.number };
}

function band(value: number): number {
  if (value < 1 / 3) {
    return 0;
  }

  return value > 2 / 3 ? 2 : 1;
}

/** Which ninth of a box a point is in, as [row, column]. */
export const ninthOf = ({ x, y }: Point): [number, number] => [band(y), band(x)];
