import type { RefObject } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import type { Comment } from '../../../../shared/ipc';
import { restingHeight } from './card-height';
import { placeCards } from './place-cards';
import { rangesFor } from './ranges';

export interface Placed {
  thread: Comment;
  top: number;
}

export interface Positions {
  placed: Placed[];
  /** The threads whose words are no longer in the document. They share one row at the top. */
  orphans: Comment[];
  /** Where that row goes, once it is drawn. */
  orphanTop: number | undefined;
  /** Where the lowest card ends, so that the page can be scrolled to it. */
  height: number;
}

/** Where the row of orphans goes: the top of the page, level with its padding. */
const TOP_OF_PAGE = 32;

const NOWHERE: Positions = { placed: [], orphans: [], orphanTop: undefined, height: 0 };

type Options = {
  root: RefObject<HTMLElement | null>;
  column: RefObject<HTMLDivElement | null>;
  threads: Comment[];
  selected: number | null;
};

type Found = { thread: Comment | null; anchor: number; height: number };

/** Which threads have lost their words, and where the row for those and each card beside its words go. */
function measure({ root, column, threads, selected }: Options): Positions {
  const body = root.current;
  const element = column.current;
  // Before the text is drawn, every quote would look removed.
  if (!body?.textContent?.trim() || !element) {
    return NOWHERE;
  }

  const origin = element.getBoundingClientRect().top;
  const orphans: Comment[] = [];
  const beside: Found[] = [];
  for (const thread of threads) {
    const range = rangesFor(body, thread)[0];
    const card = element.querySelector<HTMLElement>(`[data-card="${thread.id}"]`);
    if (!range) {
      orphans.push(thread);
    } else if (card) {
      beside.push({ thread, anchor: range.getBoundingClientRect().top - origin, height: restingHeight(card) });
    }
  }

  beside.sort((left, right) => left.anchor - right.anchor);
  const row = element.querySelector<HTMLElement>('[data-orphans]');
  const rows: Found[] = orphans.length && row ? [{ thread: null, anchor: TOP_OF_PAGE, height: row.offsetHeight }, ...beside] : beside;
  const tops = placeCards(
    rows,
    rows.findIndex((entry) => entry.thread?.id === selected)
  );
  const last = rows.length - 1;

  return {
    placed: rows.flatMap((entry, i) => (entry.thread ? [{ thread: entry.thread, top: tops[i] }] : [])),
    orphans,
    orphanTop: rows[0]?.thread === null ? tops[0] : undefined,
    height: last < 0 ? 0 : tops[last] + rows[last].height
  };
}

/** A thread object is replaced when its comments reload, so it counts as a change even where nothing moved. */
const isSame = (before: Positions, after: Positions) =>
  before.height === after.height &&
  before.orphanTop === after.orphanTop &&
  before.orphans.length === after.orphans.length &&
  before.orphans.every((thread, i) => thread === after.orphans[i]) &&
  before.placed.length === after.placed.length &&
  before.placed.every((entry, i) => entry.thread === after.placed[i].thread && entry.top === after.placed[i].top);

/** Keeps the cards beside their words while the text is edited, the pane resized or a card grows. */
export function useCardPositions(options: Options): Positions {
  const [positions, setPositions] = useState(NOWHERE);
  const { root, column, threads, selected } = options;
  // Which cards are drawn: they are watched for their size.
  const drawn = positions.orphans.map((thread) => thread.id).join();

  useLayoutEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = measure(options);
      setPositions((current) => (isSame(current, next) ? current : next));
    };

    const schedule = () => {
      frame ||= requestAnimationFrame(update);
    };

    const resized = new ResizeObserver(schedule);
    const edited = new MutationObserver(schedule);
    if (root.current) {
      resized.observe(root.current);
      edited.observe(root.current, { childList: true, subtree: true, characterData: true });
    }

    // Contents, not boxes: a box on its way to a new size must not have the cards placed again on every frame.
    column.current?.querySelectorAll('[data-card-body], [data-orphans]').forEach((card) => resized.observe(card));
    update();

    return () => {
      resized.disconnect();
      edited.disconnect();
      cancelAnimationFrame(frame);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `options` is a new object each time; these are what it holds
  }, [root, column, threads, selected, drawn]);

  return positions;
}
