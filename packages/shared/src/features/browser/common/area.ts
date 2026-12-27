// The maths behind "ask about an area of the page". Points are relative to the browser slot, in CSS pixels.

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Box extends Point, Size {}

/** A box smaller than this on either side is a click, not a selection. */
export const MIN_BOX = 8;
/** Longest side of the picture that is sent. */
export const MAX_SIDE = 2000;

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/** The box between two corners, in either drag direction, kept inside the slot. */
export function boxBetween(start: Point, end: Point, slot: Size): Box {
  const x1 = clamp(Math.min(start.x, end.x), slot.width);
  const y1 = clamp(Math.min(start.y, end.y), slot.height);

  return { x: x1, y: y1, width: clamp(Math.max(start.x, end.x), slot.width) - x1, height: clamp(Math.max(start.y, end.y), slot.height) - y1 };
}

export const isSelection = (box: Box) => box.width >= MIN_BOX && box.height >= MIN_BOX;

/**
 * Where to cut the screenshot, and how big to make the result. The screenshot has its own resolution (2x on a retina screen),
 * so the scale comes from the picture itself.
 */
export function cropOf(box: Box, slot: Size, image: Size): { source: Box; out: Size } {
  const sx = image.width / slot.width;
  const sy = image.height / slot.height;
  const source = {
    x: Math.round(box.x * sx),
    y: Math.round(box.y * sy),
    width: Math.max(1, Math.round(box.width * sx)),
    height: Math.max(1, Math.round(box.height * sy))
  };
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));

  return { source, out: { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) } };
}

/** Where the popup goes: under the box if it fits, else above it, else over the bottom of the slot. */
export function popupAt(box: Box, popup: Size, slot: Size, gap = 8): Point {
  const left = clamp(box.x, Math.max(0, slot.width - popup.width - gap));
  const below = box.y + box.height + gap;
  if (below + popup.height <= slot.height) {
    return { x: left, y: below };
  }

  const above = box.y - gap - popup.height;

  return { x: left, y: above >= 0 ? above : Math.max(0, slot.height - popup.height - gap) };
}

/**
 * The chat message: the question, then where the picture came from. The query and fragment are dropped, since they can hold
 * tokens, and the page title is left out because the site writes it.
 */
export function areaMessage(question: string, url: string, tabId: string): string {
  let page = 'the browser page';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      page = parsed.origin + parsed.pathname;
    }
  } catch {
    // no usable address
  }

  return `${question.trim()}\n\n(Selected area of ${page}, browser tab ${tabId})`;
}
