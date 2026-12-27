import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { isOver, passageAt, type HoveredPassage } from './passage-at';
import type { CommentsStore } from './store';
import { useCommentsStore } from '@/components/pane-view';

/** How long the pointer rests on a passage before its comments show, and how long it may be away before they go. */
const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 250;

type Options = {
  root: RefObject<HTMLElement | null>;
  card: RefObject<HTMLDivElement | null>;
  /** Something else has the floor: a selection, or a comment being written. */
  isOff: boolean;
};

interface Hovered {
  passage: HoveredPassage | null;
  /** Opened by a click, or in use: the pointer leaving does not close it. */
  isPinned: boolean;
}

const NOTHING: Hovered = { passage: null, isPinned: false };

/** A reply under way is not thrown away by a stray press. */
const hasDraft = (card: HTMLElement | null) => !!card?.querySelector('textarea')?.value.trim();

/** The card, or a menu opened from it, which is drawn outside it. */
const isWithin = (card: HTMLElement | null, target: EventTarget | null) =>
  !!card?.contains(target as Node) || !!(target as Element | null)?.closest?.('[role="menu"], [role="listbox"]');

interface Watch extends Omit<Options, 'isOff'> {
  comments: CommentsStore['comments'];
  current: () => Hovered;
  show: (next: Hovered) => void;
}

/** Listens for the pointer and the keys that open, pin and close the preview. Returns how to stop. */
function watchPointer({ root, card, current, show, comments }: Watch): () => void {
  let timer: number | undefined;
  const later = (delay: number, act: () => void) => {
    clearTimeout(timer);
    timer = window.setTimeout(act, delay);
  };

  const at = (e: PointerEvent) => {
    const element = root.current;

    return element?.contains(e.target as Node) ? passageAt(element, e, comments.value) : null;
  };

  const move = (e: PointerEvent) => {
    const { passage, isPinned } = current();
    const isStaying = isWithin(card.current, e.target) || (!!passage && isOver(passage.range, e));
    clearTimeout(timer);
    if (isPinned || isStaying || e.buttons) {
      return;
    }

    const next = root.current?.contains(e.target as Node);
    later(passage ? CLOSE_DELAY_MS : OPEN_DELAY_MS, () => show({ passage: next ? at(e) : null, isPinned: false }));
  };

  const down = (e: PointerEvent) => {
    clearTimeout(timer);
    if (isWithin(card.current, e.target)) {
      show({ ...current(), isPinned: true });
    } else if (!hasDraft(card.current)) {
      show(NOTHING);
    }
  };

  // A click that selected nothing, on a passage: its comments open to stay. The cursor still lands where the click was.
  const click = (e: PointerEvent) => {
    const passage = window.getSelection()?.isCollapsed ? at(e) : null;
    if (passage && !hasDraft(card.current)) {
      show({ passage, isPinned: true });
    }
  };

  const key = (e: KeyboardEvent) => {
    const isInCard = isWithin(card.current, e.target);
    // Typing somewhere else, such as the chat or another split pane, leaves the preview be.
    const isElsewhere = e.target !== document.body && !isInCard && !root.current?.contains(e.target as Node);
    if (isElsewhere) {
      return;
    }

    // Inside the card, Escape in a field is the field's own.
    const isLeaving = e.key === 'Escape' && !(e.target instanceof HTMLTextAreaElement);
    if (isLeaving || (!isInCard && !hasDraft(card.current))) {
      clearTimeout(timer);
      show(NOTHING);
    }
  };

  document.addEventListener('pointermove', move);
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('pointerup', click);
  document.addEventListener('keydown', key);

  return () => {
    clearTimeout(timer);
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('pointerup', click);
    document.removeEventListener('keydown', key);
  };
}

/** The commented passage whose comments are being looked at: hovered to read, clicked to keep open. */
export function useCommentHover({ root, card, isOff }: Options) {
  const { comments } = useCommentsStore();
  const [hovered, setHovered] = useState(NOTHING);
  const latest = useRef(hovered);
  latest.current = hovered;

  useEffect(() => {
    if (isOff) {
      return void setHovered(NOTHING);
    }

    const show = (next: Hovered) => {
      latest.current = next;
      setHovered(next);
    };

    return watchPointer({ root, card, current: () => latest.current, show, comments });
    // oxlint-disable-next-line react/exhaustive-deps -- `root` and `card` are refs
  }, [isOff]);

  return { ...hovered, close: () => setHovered(NOTHING) };
}
