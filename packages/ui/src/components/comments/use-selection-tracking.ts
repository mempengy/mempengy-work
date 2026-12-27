import { useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

/** The passage the bar is about. The range is kept so the bar can follow it as the document scrolls. */
export interface Picked {
  quote: string;
  range: Range;
}

type Options = {
  id: string | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
  /** A press inside one of these is not a press elsewhere. */
  cards: RefObject<HTMLDivElement | null>[];
  selection: Picked | null;
  setSelection: (selection: Picked | null) => void;
  isComposing: boolean;
  isHeld: boolean;
  text: string;
  close: () => void;
};

/** The text selected inside the editor, or null when the selection is empty or elsewhere. */
function readSelection(root: HTMLElement | null): Picked | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !root || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) {
    return null;
  }

  const quote = selection.toString().trim();

  return quote ? { quote, range: selection.getRangeAt(0).cloneRange() } : null;
}

/** Track the selection inside the editor. The bar waits for the pointer to be let go, so it never chases a drag. */
export function useSelectionTracking(options: Options) {
  const { id, root, wrap, cards, selection: sel, setSelection: setSel, isComposing: composing, isHeld: held, text, close } = options;
  const dragging = useRef(false);

  useEffect(() => {
    const read = () => {
      if (composing || held || dragging.current) {
        return;
      }

      setSel(readSelection(root.current));
    };

    const down = (e: Event) => {
      const at = e.target as Node;
      if (cards.some((card) => card.current?.contains(at))) {
        return;
      }

      // A started comment is not thrown away by a stray press; an empty one is.
      if (composing) {
        return void (text.trim() || close());
      }

      if (root.current?.contains(at)) {
        dragging.current = true;
        setSel(null);
      } else if (!wrap.current?.contains(at)) {
        setSel(null);
      } // the header or the chat: the user has moved on
    };

    const up = () => {
      if (!dragging.current) {
        return;
      }

      dragging.current = false;
      requestAnimationFrame(read); // after the browser has settled a click inside the old selection
    };

    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sel && !composing && !held) {
        setSel(null);
      }
    };

    document.addEventListener('selectionchange', read);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('keydown', key, true);

    return () => {
      document.removeEventListener('selectionchange', read);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('keydown', key, true);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `root`, `wrap` and `cards` are refs
  }, [composing, held, id, text, sel]);

  useDropLostSelection(root, held, setSel);
}

/** Back from the link field: the selection may be gone. */
function useDropLostSelection(root: RefObject<HTMLElement | null>, isHeld: boolean, setSelection: (selection: Picked | null) => void) {
  const wasHeld = useRef(false);

  useEffect(() => {
    if (wasHeld.current && !isHeld) {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !root.current?.contains(selection.anchorNode)) {
        setSelection(null);
      }
    }

    wasHeld.current = isHeld;
    // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref
  }, [isHeld]);
}

/** Counts up as the document scrolls or the pane is resized, so the bar stays with its passage. */
export function useFollowPassage(wrap: RefObject<HTMLElement | null>, sel: Picked | null) {
  const [, setMoved] = useState(0);

  useEffect(() => {
    const el = wrap.current;
    if (!el || !sel) {
      return;
    }

    const moved = () => setMoved((count) => count + 1);
    el.addEventListener('scroll', moved, true);
    const ro = new ResizeObserver(moved);
    ro.observe(el);

    return () => {
      el.removeEventListener('scroll', moved, true);
      ro.disconnect();
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `wrap` is a ref
  }, [sel]);
}
