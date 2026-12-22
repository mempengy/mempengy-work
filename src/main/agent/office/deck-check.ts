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

const words = (p: Primitive) =>
  (p.lines ?? [])
    .flatMap((l) => l.runs ?? [])
    .map((r) => r.text)
    .join(' ')
    .trim();
const quote = (s: string) => `"${s.length > 32 ? `${s.slice(0, 32)}…` : s}"`;

/** Where the text of a box really is, which can be more or less than the box. */
function inked(p: Primitive): Box {
  const lines = p.lines ?? [];
  const top = Math.min(...lines.map((l) => l.y));

  return { x: p.x, y: top, w: p.w, h: Math.max(...lines.map((l) => l.y + l.height)) - top };
}

export function checkSlide(n: number, width: number, height: number, primitives: Primitive[], sparseMatters: boolean): string[] {
  const out: string[] = [];
  // The sideways axis label of a matrix is turned, so its unturned box says nothing.
  const turned = new Set(primitives.filter((p) => p.name === 'Axis label').map((p) => p.shapeId));
  const upright = primitives.filter((p) => !turned.has(p.shapeId));
  const texts = upright.filter((p) => p.kind === 'textBox' && words(p));
  for (const p of texts) {
    const ink = inked(p);
    const over = Math.max(ink.y + ink.h - (p.y + p.h), p.y - ink.y);
    if (over > 6) {
      out.push(`Slide ${n}: text ${quote(words(p))} runs ${Math.round(over)}px past its box. Shorten it or give it more room.`);
    }
  }

  for (const p of upright) {
    if (p.x < -2 || p.y < -2 || p.x + p.w > width + 2 || p.y + p.h > height + 2) {
      out.push(`Slide ${n}: ${words(p) ? quote(words(p)) : (p.name ?? p.kind)} reaches off the slide.`);
    }
  }

  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = inked(texts[i]);
      const b = inked(texts[j]);
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      // Boxes may touch; lines of text on top of each other may not.
      if (w > 12 && h > 8) {
        out.push(`Slide ${n}: text ${quote(words(texts[i]))} overlaps ${quote(words(texts[j]))}.`);
      }
    }
  }

  if (sparseMatters) {
    const bottoms = primitives.map((p) => (p.kind === 'textBox' ? (words(p) ? inked(p).y + inked(p).h : 0) : p.y + p.h)).filter((b) => b < height * 0.88);
    if (Math.max(0, ...bottoms) < height * 0.45) {
      out.push(`Slide ${n}: the lower half is empty. Use a layout that fills it (cards, kpi, chart, image_text).`);
    }
  }

  return [...new Set(out)];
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

      const l = deck.layoutSlide(i) as unknown as { width: number; height: number; primitives: Primitive[] };
      out.push(...checkSlide(i + 1, l.width, l.height, l.primitives, !covers.has(i + 1)));
    }

    return out;
  } finally {
    deck.dispose();
  }
}
