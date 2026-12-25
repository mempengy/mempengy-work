import { initWasm, openPresentation } from '@betteroffice/pptx-native';

/**
 * Problems found in the slides as they are actually laid out, with real font measurements: text running past its box, things off the
 * slide, text on top of text, and slides that are mostly blank.
 */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Primitive extends Box {
  kind: string;
  name?: string;
  shapeId?: string;
  lines?: { y: number; height: number; runs?: { text: string }[] }[];
}

const words = (primitive: Primitive) =>
  (primitive.lines ?? [])
    .flatMap((line) => line.runs ?? [])
    .map((run) => run.text)
    .join(' ')
    .trim();
const quote = (text: string) => `"${text.length > 32 ? `${text.slice(0, 32)}…` : text}"`;

/** Where the text of a box really is, which can be more or less than the box. */
function inked(primitive: Primitive): Box {
  const lines = primitive.lines ?? [];
  const top = Math.min(...lines.map((line) => line.y));

  return { x: primitive.x, y: top, w: primitive.w, h: Math.max(...lines.map((line) => line.y + line.height)) - top };
}

/** Where a shape's ink ends. An empty text box draws nothing. */
function bottomOf(primitive: Primitive): number {
  if (primitive.kind !== 'textBox') {
    return primitive.y + primitive.h;
  }

  return words(primitive) ? inked(primitive).y + inked(primitive).h : 0;
}

export function checkSlide(
  slideNumber: number,
  { width, height, primitives, sparseMatters }: { width: number; height: number; primitives: Primitive[]; sparseMatters: boolean }
): string[] {
  // The sideways axis label of a matrix is turned, so its unturned box says nothing.
  const turned = new Set(primitives.filter((primitive) => primitive.name === 'Axis label').map((primitive) => primitive.shapeId));
  const upright = primitives.filter((primitive) => !turned.has(primitive.shapeId));
  const texts = upright.filter((primitive) => primitive.kind === 'textBox' && words(primitive));
  const problems = [...overruns(texts), ...offSlide(upright, width, height), ...overlaps(texts)];
  if (sparseMatters && isLowerHalfEmpty(primitives, height)) {
    problems.push('the lower half is empty. Use a layout that fills it (cards, kpi, chart, image_text).');
  }

  return [...new Set(problems.map((problem) => `Slide ${slideNumber}: ${problem}`))];
}

function overruns(texts: Primitive[]): string[] {
  return texts.flatMap((primitive) => {
    const ink = inked(primitive);
    const over = Math.max(ink.y + ink.h - (primitive.y + primitive.h), primitive.y - ink.y);

    return over > 6 ? [`text ${quote(words(primitive))} runs ${Math.round(over)}px past its box. Shorten it or give it more room.`] : [];
  });
}

function offSlide(shapes: Primitive[], width: number, height: number): string[] {
  return shapes
    .filter((shape) => shape.x < -2 || shape.y < -2 || shape.x + shape.w > width + 2 || shape.y + shape.h > height + 2)
    .map((shape) => `${words(shape) ? quote(words(shape)) : (shape.name ?? shape.kind)} reaches off the slide.`);
}

/** Boxes may touch; lines of text on top of each other may not. */
function overlaps(texts: Primitive[]): string[] {
  return texts.flatMap((one, i) =>
    texts
      .slice(i + 1)
      .filter((other) => collides(inked(one), inked(other)))
      .map((other) => `text ${quote(words(one))} overlaps ${quote(words(other))}.`)
  );
}

function collides(first: Box, second: Box): boolean {
  const overlapWidth = Math.min(first.x + first.w, second.x + second.w) - Math.max(first.x, second.x);
  const overlapHeight = Math.min(first.y + first.h, second.y + second.h) - Math.max(first.y, second.y);

  return overlapWidth > 12 && overlapHeight > 8;
}

function isLowerHalfEmpty(primitives: Primitive[], height: number): boolean {
  const bottoms = primitives.map(bottomOf).filter((bottom) => bottom < height * 0.88);

  return Math.max(0, ...bottoms) < height * 0.45;
}

/** The checks over a deck, or over one slide of it. `covers` are slide numbers where empty space is meant. */
export async function checkLayout(bytes: Uint8Array, only?: number, covers: ReadonlySet<number> = new Set()): Promise<string[]> {
  await initWasm();
  const deck = openPresentation(bytes);
  try {
    const count = deck.snapshot().slides.length;
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      if (only && only !== i + 1) {
        continue;
      }

      const layout = deck.layoutSlide(i) as unknown as { width: number; height: number; primitives: Primitive[] };
      out.push(...checkSlide(i + 1, { width: layout.width, height: layout.height, primitives: layout.primitives, sparseMatters: !covers.has(i + 1) }));
    }

    return out;
  } finally {
    deck.dispose();
  }
}
