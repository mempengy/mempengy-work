import { MessageSquarePlus, Quote as QuoteIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { addQuote } from '@/quotes';
import { createSideChat, statusOf } from '@/agent';

import { useAnimatedPresence } from '../ui/motion';
import { copy } from '@mempengy/themes/active';
import { useComposerKey, usePaneThreadId } from '@/pane-context';

type Root = { current: HTMLElement | null };

/** The selected passage and where its popover goes. */
interface Selected {
  x: number;
  y: number;
  text: string;
  userIndex?: number;
  label: string;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** The text selection, if it lies wholly inside `el`. */
function readSelection(el: HTMLElement | null): Selected | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !el || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) {
    return null;
  }

  const text = selection.toString().trim();
  if (!text) {
    return null;
  }

  const node = selection.anchorNode?.nodeType === Node.ELEMENT_NODE ? (selection.anchorNode as Element) : selection.anchorNode?.parentElement;
  const source = node?.closest<HTMLElement>('[data-side-chat-index]');
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  const bounds = findBounds(el);

  return {
    x: clamp(rect.left + rect.width / 2, bounds.left + 60, bounds.right - 60),
    y: clamp(rect.bottom + 8, bounds.top + 56, bounds.bottom - 56),
    text,
    userIndex: source?.dataset.sideChatIndex ? Number(source.dataset.sideChatIndex) : undefined,
    label: source?.dataset.sideChatLabel || copy.chat.history.label
  };
}

/** Where the quote button may go: inside the split pane the text is in, not just the window. */
function findBounds(el: HTMLElement) {
  return el.closest('[data-pane]')?.getBoundingClientRect() ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
}

function clearSelectionIn(el: HTMLElement | null) {
  const selection = window.getSelection();
  if (el && selection && (el.contains(selection.anchorNode) || el.contains(selection.focusNode))) {
    selection.removeAllRanges();
  }
}

/** Watches the pointer and the selection, and reports what is selected inside `root`. Returns the way to stop. */
function watchSelection(root: Root, onSelect: (selected: Selected | null) => void) {
  let pointerStartedInsideRoot = false;
  let pointerSelecting = false;

  const read = () => {
    const el = root.current;
    const isKeyboardSelection = !!el && el.contains(document.activeElement);
    const isSettled = !pointerSelecting && (pointerStartedInsideRoot || isKeyboardSelection);
    onSelect(isSettled ? readSelection(el) : null);
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-quote-popover]')) {
      return;
    }

    const el = root.current;
    pointerStartedInsideRoot = !!el && target instanceof Node && el.contains(target);
    pointerSelecting = pointerStartedInsideRoot;
    if (!pointerStartedInsideRoot) {
      clearSelectionIn(el);
    }

    onSelect(null);
  };

  const onPointerUp = () => {
    if (pointerStartedInsideRoot) {
      pointerSelecting = false;
      requestAnimationFrame(read);

      return;
    }

    requestAnimationFrame(() => {
      if (!pointerStartedInsideRoot) {
        clearSelectionIn(root.current);
        onSelect(null);
      }
    });
  };

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('selectionchange', read);

  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('selectionchange', read);
  };
}

function askInSideChat(id: string | null, selected: Selected) {
  if (id) {
    void createSideChat(id, { type: 'chat', label: selected.label, quote: selected.text }, selected.userIndex);
  }
}

function QuoteButtons({ selected, onQuote, onSide }: { selected: Selected; onQuote: () => void; onSide: () => void }) {
  const id = usePaneThreadId();
  const composerKey = useComposerKey();
  const isParentBusy = ['running', 'approval'].includes(statusOf(id));
  const done = () => window.getSelection()?.removeAllRanges();

  return (
    <>
      <button
        className="press flex items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent"
        onClick={() => {
          addQuote(composerKey, selected.text);
          done();
          onQuote();
        }}
      >
        <QuoteIcon size={13} />
        {copy.chat.quote.quote}
      </button>
      <span className="mx-0.5 h-4 w-px bg-border" />
      <button
        disabled={isParentBusy}
        title={isParentBusy ? copy.chat.quote.waitFirst : copy.chat.quote.sideTitle}
        className="press flex items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent disabled:opacity-40"
        onClick={() => {
          askInSideChat(id, selected);
          done();
          onSide();
        }}
      >
        <MessageSquarePlus size={13} />
        {copy.chat.quote.side}
      </button>
    </>
  );
}

/** A "Quote" button that appears over a text selection inside `root`; it adds the passage to the next message. */
export function QuoteOnSelect({ root, onAdd }: { root: Root; onAdd: () => void }) {
  const [pos, setPos] = useState<Selected | null>(null);
  // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref; its listeners attach once
  useEffect(() => watchSelection(root, setPos), []);
  const posPresence = useAnimatedPresence(!!pos);
  const lastPos = useRef(pos);
  if (pos) {
    lastPos.current = pos;
  }

  const shownPos = pos ?? lastPos.current;
  if (!posPresence.mounted || !shownPos) {
    return null;
  }

  return (
    <div
      data-quote-popover
      className="fixed z-40"
      style={{ left: shownPos.x, top: shownPos.y, transform: 'translateX(-50%)' }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div
        data-state={posPresence.state}
        data-side="bottom"
        onAnimationEnd={posPresence.onAnimationEnd}
        className="popover-motion flex items-center gap-1 rounded-lg border bg-popover p-1.5 text-xs font-medium shadow-popover"
      >
        <QuoteButtons
          selected={shownPos}
          onQuote={() => {
            setPos(null);
            onAdd();
          }}
          onSide={() => setPos(null)}
        />
      </div>
    </div>
  );
}
