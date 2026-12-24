/**
 * Reading a window: for `computer_look`, and after an action so the model sees what came of it without asking. Each read replaces
 * the window's element tokens, so what was read is recorded here as what may be acted on next.
 */
import type { ComputerDriver, DriverResult, WindowInfo } from './driver';
import { elementTree, imageParts, untrusted, type Element, type Item, type Part } from './results';
import { timePart } from './timing';
import { theme } from '../../themes/active';

export const MAX_IMAGE = 1280;

/** How long to wait before each read after an action, until two reads in a row show the same window. */
export const SETTLE_DELAYS_MS = [150, 200, 300, 500];

/** The same when the window was read just before the action, so a change can be noticed sooner. */
export const EARLY_SETTLE_DELAYS_MS = [60, 90, 200, 300, 500];

/** How long a window that shows no change is given before the action is taken to have changed nothing. */
const QUIET_MS = 350;

/** With no more elements than the window's own frame and buttons, the list says nothing about what is in it. */
const SPARSE_TREE = 5;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What was last shown of a chat's window. */
export interface Shown {
  tokens: Set<string>;
  /** The middle of each element, from the window's top-left corner, so it holds when the window moves. */
  centres: Map<string, { x: number; y: number }>;
  /** Where each element is, from the same corner. */
  boxes: Map<string, Box>;
  /** Screenshot pixels for each screen point. */
  scale: number;
  items: Item[];
  /** The driver's outline, which unlike the lines shown has no tokens, so two reads can be compared. */
  outline: string;
  /** How many dialog sheets the window showed. */
  sheets: number;
}

export interface WindowRead {
  driver: ComputerDriver;
  shown: Map<string, Shown>;
  /** The chat and window, as `shown` is keyed. */
  key: string;
  window: WindowInfo;
}

const fetchState = async ({ driver, window }: WindowRead, hasScreenshot: boolean): Promise<DriverResult> => {
  const result = await driver.call('get_window_state', {
    pid: window.pid,
    window_id: window.windowId,
    tree_format: 'both',
    max_image_dimension: MAX_IMAGE,
    ...(hasScreenshot ? { screenshot_format: 'jpeg', screenshot_quality: 75 } : { include_screenshot: false })
  });
  if (result.isError) {
    throw new Error(`The window could not be read (${result.errorCode ?? 'unknown error'}).`);
  }

  return result;
};

const outlineOf = (result: DriverResult) => String(result.data.tree_markdown ?? '');

/** The lines that mention any of the words in `query`, which are separated by `|`. */
function matching(text: string, query: string): string {
  const words = query.toLowerCase().split('|').filter(Boolean);
  const lines = text.split('\n');
  const found = lines.filter((line) => words.some((word) => line.toLowerCase().includes(word)));

  return [`(${found.length} of ${lines.length} lines match)`, ...found].join('\n');
}

export interface Recorded {
  /** The window's lines, not yet marked as data. */
  text: string;
  /** How many elements may be acted on. */
  size: number;
}

/** Records what the model is about to be shown, and returns it as lines of text. */
function record({ shown, key, window }: WindowRead, result: DriverResult): Recorded {
  const elements = (result.data.elements ?? []) as Element[];
  const tree = elementTree(elements, outlineOf(result));
  // The window's own element was read together with the others, so it says where the window was then, even if it moved since it was listed.
  const corner = elements.find((element) => element.role === 'AXWindow' && element.frame)?.frame ?? window;
  const boxes = new Map(
    elements.flatMap(({ element_token: token, frame }) => (frame ? [[token, { ...frame, x: frame.x - corner.x, y: frame.y - corner.y }] as const] : []))
  );
  const centres = new Map([...boxes].map(([token, { x, y, w, h }]) => [token, { x: x + w / 2, y: y + h / 2 }]));
  const width = Number(result.data.screenshot_width ?? 0);
  shown.set(key, {
    tokens: tree.tokens,
    items: tree.items,
    outline: outlineOf(result),
    sheets: tree.text.match(/^\s*(?:\[\S+\] )?Sheet\b/gm)?.length ?? 0,
    centres,
    boxes,
    scale: width && window.width ? width / window.width : (shown.get(key)?.scale ?? 0)
  });

  return { text: tree.text || '(no elements)', size: tree.tokens.size };
}

const sizeLine = (result: DriverResult) =>
  result.data.screenshot_width
    ? `Screenshot ${result.data.screenshot_width}×${result.data.screenshot_height}.`
    : `No screenshot: the user may need to allow Screen Recording for ${theme.brand.shortName} and restart it.`;

/**
 * The elements, with a screenshot when asked for, when they say too little to go on, and the first time a chat sees the window,
 * since the model asks for one then anyway. It is always taken, which costs little, and left out of what is sent otherwise, which
 * saves the model reading it.
 */
export async function lookAt(read: WindowRead, { wantsScreenshot, query }: { wantsScreenshot?: boolean; query?: string } = {}): Promise<Part[]> {
  const isFirstLook = !read.shown.has(read.key) && !query;
  const result = await fetchState(read, true);
  const { text, size } = record(read, result);
  const worded = untrusted(query ? matching(text, query) : text);
  if (!(wantsScreenshot ?? isFirstLook) && size > SPARSE_TREE) {
    return [{ type: 'text', text: `Elements only: ask with screenshot: true to see the window.\n${worded}` }];
  }

  return [{ type: 'text', text: `${sizeLine(result)}\n${worded}` }, ...imageParts(result)];
}

/** A line without its numbers, so a clock or a percentage reads the same from one moment to the next. */
const withoutNumbers = (line: string) => line.replace(/\d[\d.,:]*/g, '#');

/** The lines where only a number changed between two reads, or nothing when more than that did. */
function changedNumbers(before: string, now: string): Set<number> | undefined {
  const old = before.split('\n');
  const lines = now.split('\n');
  if (old.length !== lines.length || lines.some((line, i) => withoutNumbers(line) !== withoutNumbers(old[i]))) {
    return undefined;
  }

  return new Set(lines.flatMap((line, i) => (line === old[i] ? [] : [i])));
}

export interface Settling {
  delays: number[];
  signal: AbortSignal | undefined;
  /**
   * The window's outline just before the action. With it, a window that has visibly changed and then holds still is settled at
   * once. Without it, or with no change seen yet, the full quiet time is waited, since the action may not have shown so far.
   */
  before?: string;
}

/**
 * The elements once they stop changing, or the last read when they keep on. A number that changes on every read, such as a timer
 * or a progress bar, is not waited for.
 */
export async function readSettled(read: WindowRead, { delays, signal, before }: Settling): Promise<Recorded | undefined> {
  let previous: DriverResult | undefined;
  let restless = new Set<number>();
  let waitedMs = 0;
  for (const delay of delays) {
    await timePart('settle', () => new Promise((done) => setTimeout(done, delay)));
    waitedMs += delay;
    if (signal?.aborted) {
      break;
    }

    const result = await fetchState(read, false);
    const outline = outlineOf(result);
    const changed = previous && changedNumbers(outlineOf(previous), outline);
    const isStill = !!changed && [...changed].every((line) => restless.has(line));
    const canFinish = before === undefined || waitedMs >= QUIET_MS || withoutNumbers(before) !== withoutNumbers(outline);
    previous = result;
    restless = changed ?? new Set();
    if (isStill && canFinish) {
      break;
    }
  }

  return previous && record(read, previous);
}

/**
 * The window after an action. The elements are enough to go on with, so a screenshot is sent only when asked for (the action was
 * aimed at a point) or when there are too few elements to tell what happened. `settled` is a read that has only just been made.
 */
export async function viewAfter(
  read: WindowRead,
  { needsScreenshot, settled: known, ...settling }: Settling & { needsScreenshot: boolean; settled?: Recorded }
): Promise<Part[]> {
  const settled = known ?? (await readSettled(read, settling));
  if (!settled) {
    return [];
  }

  if (!needsScreenshot && settled.size > SPARSE_TREE) {
    return [{ type: 'text', text: `The window now:\n${untrusted(settled.text)}` }];
  }

  const [first, ...images] = await lookAt(read, { wantsScreenshot: true });

  return [{ type: 'text', text: `The window now:\n${(first as { text: string }).text}` }, ...images];
}
