import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { COMMENTS_COLUMN_W } from './dock';
import { useCommentsStore } from '@/components/pane-view';

type Options = {
  card: RefObject<HTMLDivElement | null>;
  wrap: RefObject<HTMLElement | null>;
  range: Range | undefined;
  isMounted: boolean;
  isPinned: boolean;
};

/** The author line's height, which the bar stays under when the passage is in the title. */
const AUTHOR_LINE_HEIGHT = 32;

export const isInTitle = (range: Range) => {
  const start = range.startContainer;

  return !!(start instanceof Element ? start : start.parentElement)?.closest('[data-doc-title]');
};

/** Where the bar goes inside the pane, from where its passage is and how big the bar is. */
function placeBar(at: DOMRect, view: DOMRect, size: { w: number; h: number }, clear: number) {
  const half = size.w / 2 + 4;
  const left = Math.min(Math.max(at.left + at.width / 2 - view.left, half), Math.max(view.width - half, half));
  // Under the passage, or over it when there is no room under.
  const under = at.bottom - view.top + 8 + clear;
  const below = under + size.h <= view.height - 8;
  const top = Math.min(Math.max(below ? under : at.top - view.top - size.h - 8, 8), Math.max(view.height - size.h - 8, 8));
  const side = below ? 'bottom' : 'top';
  const room = { below: view.height - top - size.h - 8, above: top - 8 };

  return { left, top, side, room };
}

/** The bar's place on screen, or null while there is nothing to place it against. */
export function useBarPlacement({ card, wrap, range, isMounted, isPinned }: Options) {
  const { commentsDocked, commentsShown } = useCommentsStore();
  const lastRect = useRef<DOMRect | null>(null);
  // The bar's own size, which its menus do not change: they hang off it.
  const [size, setSize] = useState({ w: 300, h: 80 });
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) {
      return;
    }

    const measure = () => setSize((cur) => (cur.w === el.offsetWidth && cur.h === el.offsetHeight ? cur : { w: el.offsetWidth, h: el.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => ro.disconnect();
  }, [card, isMounted]);

  const pane = wrap.current?.getBoundingClientRect();
  // A card stays off the comments column.
  const columnWidth = commentsDocked.value && commentsShown.value ? COMMENTS_COLUMN_W : 0;
  const view = pane && new DOMRect(pane.x, pane.y, pane.width - columnWidth, pane.height);
  if (!isMounted || !range || !view) {
    return null;
  }

  // A range whose text was just redrawn measures as nothing for a moment: keep the last place.
  const now = range.getBoundingClientRect();
  if (now.width || now.height) {
    lastRect.current = now;
  }

  const at = lastRect.current ?? now;
  // Scrolled out of sight, the bar goes too and comes back with its passage. A comment being written stays.
  const isGone = !isPinned && (at.bottom < view.top + 4 || at.top > view.bottom - 4);

  return { ...placeBar(at, view, size, isInTitle(range) ? AUTHOR_LINE_HEIGHT : 0), isGone };
}
