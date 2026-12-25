import type { Box, DeckPage, SlideParagraph, SlideShapeBox } from '../../../../src/shared/slide-pin';
import { initWasm, openPresentation } from '@betteroffice/pptx-native';

/** The shapes and lines of a deck's slides where the layout engine puts them, for pins to be matched against. */

interface Primitive {
  kind: string;
  objectId?: number;
  shapeId?: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines?: { x: number; y: number; width: number; height: number; start: number }[];
  paragraphs?: { runs: { text: string }[] }[];
  primitives?: Primitive[];
}

interface Frame {
  width: number;
  height: number;
}

const toBox = (frame: Frame, { x, y, width, height }: Box): Box => ({
  x: x / frame.width,
  y: y / frame.height,
  width: width / frame.width,
  height: height / frame.height
});

/** Where each paragraph of a text box starts in its story: one character apart from the one before. */
function paragraphsOf(textBox: Primitive, frame: Frame): SlideParagraph[] {
  let start = 0;

  return (textBox.paragraphs ?? []).map((paragraph) => {
    const text = paragraph.runs.map((run) => run.text).join('');
    const end = start + text.length;
    const lines = (textBox.lines ?? []).filter((line) => line.start >= start && line.start <= end);
    start = end + 1;
    const top = Math.min(...lines.map((line) => line.y));
    const bottom = Math.max(...lines.map((line) => line.y + line.height));
    const left = Math.min(...lines.map((line) => line.x));
    const right = Math.max(...lines.map((line) => line.x + line.width));
    const box = lines.length ? { x: left, y: top, width: right - left, height: bottom - top } : { x: -1, y: -1, width: 0, height: 0 };

    return { text, ...toBox(frame, box) };
  });
}

/** The words inside a table or chart, which holds them as parts of its own. */
function nestedParagraphs(primitive: Primitive, frame: Frame): SlideParagraph[] {
  const own = primitive.kind === 'textBox' ? paragraphsOf(primitive, frame) : [];

  return [...own, ...(primitive.primitives ?? []).flatMap((part) => nestedParagraphs(part, frame))];
}

/** One box per shape: a shape and the text drawn on it arrive apart. */
function shapesOf(primitives: Primitive[], frame: Frame): SlideShapeBox[] {
  const shapes = new Map<string, SlideShapeBox>();
  for (const primitive of primitives) {
    const { shapeId, objectId } = primitive;
    if (!shapeId || objectId === undefined) {
      continue;
    }

    const paragraphs = nestedParagraphs(primitive, frame);
    const known = shapes.get(shapeId);
    if (known) {
      known.paragraphs.push(...paragraphs);
      known.name ||= primitive.name ?? '';
    } else {
      const box = toBox(frame, { x: primitive.x, y: primitive.y, width: primitive.w, height: primitive.h });
      shapes.set(shapeId, { id: objectId, ref: shapeId, name: primitive.name ?? '', ...box, paragraphs });
    }
  }

  return [...shapes.values()];
}

function pagesOf(deck: ReturnType<typeof openPresentation>): DeckPage[] {
  return deck.snapshot().slides.map((slide, index) => {
    let shapes: SlideShapeBox[] | undefined;

    return {
      key: Number(slide.id.split(':').pop()),
      number: index + 1,
      shapes: () => {
        if (!shapes) {
          const frame = deck.layoutSlide(index);
          shapes = shapesOf(frame.primitives as unknown as Primitive[], frame);
        }

        return shapes;
      }
    };
  });
}

/** Runs `fn` on the slides of a deck file. The pages are good only until it returns. */
export async function withDeckPages<TResult>(bytes: Uint8Array, fn: (pages: DeckPage[]) => TResult): Promise<TResult> {
  await initWasm();
  const deck = openPresentation(bytes);
  try {
    return fn(pagesOf(deck));
  } finally {
    deck.dispose();
  }
}
