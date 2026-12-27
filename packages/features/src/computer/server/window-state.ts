/**
 * Reading a window: for `computer_look`, and after an action so the model sees what came of it without asking. Each read replaces
 * the window's element tokens, so what was read is recorded here as what may be acted on next.
 */
import type { ComputerDriver, DriverResult, WindowInfo } from './driver';
import { elementTree, imageParts, untrusted, type Element, type Part } from './results';
import { timePart } from './timing';
import { assignIds, type Shown, type Views } from './views';
import { theme } from '@mempengy/shared/feature-api/shared';

export const MAX_IMAGE = 1280;

/** How long to wait before each read after an action, until two reads in a row show the same window. */
export const SETTLE_DELAYS_MS = [150, 200, 300, 500];

/** The same when the window was read just before the action, so a change can be noticed sooner. */
export const EARLY_SETTLE_DELAYS_MS = [60, 90, 200, 300, 500];

/** How long a window that shows no change is given before the action is taken to have changed nothing. */
const QUIET_MS = 350;

/** How long the driver may take to list a window. Its own limit of one second cuts off large windows. */
const LIST_TIMEOUT_MS = 3000;

/** With no more elements than the window's own frame and buttons, the list says nothing about what is in it. */
const SPARSE_TREE = 5;

export interface WindowRead {
  driver: ComputerDriver;
  shown: Views;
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
    timeout_ms: LIST_TIMEOUT_MS,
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
  isPartial: boolean;
}

/** Records what the model is about to be shown, and returns it as lines of text. */
function record({ shown, key, window }: WindowRead, result: DriverResult, restless = new Set<number>()): Recorded {
  const elements = (result.data.elements ?? []) as Element[];
  const previous = shown.get(key);
  const tree = elementTree(elements, outlineOf(result), (items) => assignIds(items, previous?.items ?? [], shown.newId));
  // The window's own element was read together with the others, so it says where the window was then, even if it moved since it was listed.
  const corner = elements.find((element) => element.role === 'AXWindow' && element.frame)?.frame ?? window;
  const boxes = new Map(
    elements.flatMap(({ element_token: token, frame }) => (frame ? [[token, { ...frame, x: frame.x - corner.x, y: frame.y - corner.y }] as const] : []))
  );
  const width = Number(result.data.screenshot_width ?? 0);
  const isPartial = tree.isCut || !!result.data.truncated;
  shown.set(key, {
    items: tree.items,
    nodes: tree.nodes,
    outline: outlineOf(result),
    restless,
    sheets: tree.nodes.filter((node) => node.role === 'Sheet').length,
    boxes,
    scale: width && window.width ? width / window.width : (previous?.scale ?? 0),
    isPartial
  });

  return { text: tree.text || '(no elements)', size: tree.items.length, isPartial };
}

/** Without this the model takes a missing button for one the app does not have. */
const partialNote = ({ isPartial }: Pick<Recorded, 'isPartial'>) =>
  isPartial ? 'Only part of this window could be listed, so something missing here may still be there. Look at a screenshot before deciding it is not.\n' : '';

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
  const recorded = record(read, result);
  const { text, size } = recorded;
  const worded = partialNote(recorded) + untrusted(query ? matching(text, query) : text);
  if (query) {
    read.shown.countOther(read.key);
  } else {
    read.shown.sendWhole(read.key, text);
  }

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

type Before = Pick<Shown, 'outline' | 'restless'>;

const CLOCK_TIME = /\d:\d\d/;

/**
 * Whether a window shows that an action did something. A number that was already changing by itself does not, nor does a time of
 * day, which mostly stands still between two reads and so cannot be told from a result.
 */
function hasTakenEffect({ outline, restless }: Before, now: string): boolean {
  const changed = changedNumbers(outline, now);
  if (!changed) {
    return true;
  }

  const lines = now.split('\n');

  return [...changed].some((line) => !restless.has(line) && !CLOCK_TIME.test(lines[line]));
}

export interface Settling {
  delays: number[];
  signal: AbortSignal | undefined;
  /**
   * The window just before the action. With it, a window that has visibly changed and then holds still is settled at once.
   * Without it, or with no change seen yet, the full quiet time is waited, since the action may not have shown so far.
   */
  before?: Before;
}

/** The lines whose numbers change by themselves: known before, or changed more than once since. A result changes once. */
function restlessLines(known: Before | undefined, changes: Set<number>[], outline: string): Set<number> {
  const again = changes.flatMap((changed, i) => [...changed].filter((line) => changes.slice(0, i).some((earlier) => earlier.has(line))));

  // Positions say nothing once lines have come or gone.
  return new Set([...again, ...(known && changedNumbers(known.outline, outline) ? known.restless : [])]);
}

/**
 * The elements once they stop changing, or the last read when they keep on. A number that changes on every read, such as a timer
 * or a progress bar, is not waited for.
 */
export async function readSettled(read: WindowRead, { delays, signal, before }: Settling): Promise<Recorded | undefined> {
  let previous: DriverResult | undefined;
  /** Which numbers changed at each read, since lines last came or went. */
  let changes: Set<number>[] = [];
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
    const lastChanged = changes.at(-1);
    const isStill = !!changed && [...changed].every((line) => lastChanged?.has(line));
    const canFinish = !before || waitedMs >= QUIET_MS || hasTakenEffect(before, outline);
    previous = result;
    changes = changed ? [...changes, changed] : [];
    if (isStill && canFinish) {
      break;
    }
  }

  return previous && record(read, previous, restlessLines(read.shown.get(read.key), changes, outlineOf(previous)));
}

/** The window as text: only what changed, when the model still has the rest. */
function wordChanges({ shown, key }: WindowRead, settled: Recorded): string {
  // What is missing from a partial list is not known to be gone.
  const changes = settled.isPartial ? undefined : shown.sendChanges(key, settled.text);
  if (!changes) {
    shown.sendWhole(key, settled.text);

    return `The window now:\n${partialNote(settled)}${untrusted(settled.text)}`;
  }

  if (!changes.length) {
    return 'The window now: nothing in its elements changed since you last saw it.';
  }

  return `The window now, only what changed since you last saw it (~ changed, + new, - gone). All else is as before, with the same ids; computer_look shows all of it.\n${untrusted(changes.join('\n'))}`;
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
    return [{ type: 'text', text: wordChanges(read, settled) }];
  }

  const [first, ...images] = await lookAt(read, { wantsScreenshot: true });

  return [{ type: 'text', text: `The window now:\n${(first as { text: string }).text}` }, ...images];
}
