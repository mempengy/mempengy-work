import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { addComment } from './add-comment';
import { anchorOfRange } from './ranges';
import { useCommentHighlights } from './use-comment-highlights';
import { useFollowPassage, useSelectionTracking, type Picked } from './use-selection-tracking';
import { useCommentsStore } from '@/components/pane-view';

type Options = {
  id: string | null;
  doc: number | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
};

const FOCUS_SETTLES_MS = 60;

/** Puts the cursor just after the passage, where the user was before they started to comment on it. */
function placeCursorAfter(range: Range) {
  const end = range.cloneRange();
  end.collapse(false);
  const node = end.endContainer;
  const element = node instanceof Element ? node : node.parentElement;
  element?.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])')?.focus({ preventScroll: true });
  // The editor puts its own selection back when it takes the focus, so the cursor is placed after it has.
  setTimeout(() => {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(end);
  }, FOCUS_SETTLES_MS);
}

/** The selected passage, and the comment being written about one. */
export function useCommentDraft({ id, doc, root, wrap }: Options) {
  const store = useCommentsStore();
  const [selection, setSelection] = useState<Picked | null>(null);
  const [passage, setPassage] = useState<Picked | null>(null); // what the comment being written is on
  const [isHeld, setHeld] = useState(false); // a field in the bar has focus, so the text selection is elsewhere for now
  const bar = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');

  const close = () => {
    setPassage(null);
    setHeld(false);
    setText('');
    setSelection(null);
  };

  const start = () => {
    setPassage(selection);
    setSelection(null);
  };

  /** Given up on by the user, who goes back to writing. */
  const cancel = () => {
    close();
    if (passage) {
      placeCursorAfter(passage.range);
    }
  };

  const add = async () => {
    if (!id || !doc || !passage || !text.trim()) {
      return;
    }

    const anchor = root.current ? anchorOfRange(root.current, passage.range, passage.quote) : undefined;
    await addComment({ store, id, doc, quote: passage.quote, anchor, body: text.trim(), onAdded: close });
  };

  useCommentHighlights(root, id);
  const cards = [bar, composer];
  useSelectionTracking({ id, root, wrap, cards, selection, setSelection, isComposing: !!passage, isHeld, text, close });
  useFollowPassage(wrap, passage ?? selection);

  // The passage stays marked while focus is in a field of the bar or the composer.
  const marked = passage ?? (isHeld ? selection : null);
  useEffect(() => {
    if (!CSS.highlights || !marked) {
      return;
    }

    CSS.highlights.set('pending', new Highlight(marked.range));

    return () => void CSS.highlights.delete('pending');
  }, [marked]);

  // Nothing carries over to another document.
  // oxlint-disable-next-line react/exhaustive-deps -- only for another document
  useEffect(() => close, [id, doc]);

  return { selection, setSelection, passage, setHeld, isHeld, bar, composer, text, setText, start, cancel, add };
}
