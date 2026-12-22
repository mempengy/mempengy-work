import { MessageSquarePlus, Quote as QuoteIcon } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { addQuote } from '@/quotes';
import { createSideChat, stateOf } from '@/agent';
import { activeId } from '@/state';
import { useAnimatedPresence } from '../ui/motion';
import { copy } from '../../../../themes/active';

/** A "Quote" button that appears over a text selection inside `root`; it adds the passage to the next message. */
export function QuoteOnSelect({ root, onAdd }: { root: { current: HTMLElement | null }; onAdd: () => void }) {
  const [pos, setPos] = useState<{ x: number; y: number; text: string; userIndex?: number; label: string } | null>(null);
  const parentBusy = ['running', 'approval'].includes(stateOf(activeId.value).status);
  useEffect(() => {
    let pointerStartedInsideRoot = false;
    let pointerSelecting = false;
    const clearRootSelection = () => {
      const el = root.current;
      const selection = window.getSelection();
      if (el && selection && (el.contains(selection.anchorNode) || el.contains(selection.focusNode))) {
        selection.removeAllRanges();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-quote-popover]')) {
        return;
      }

      const el = root.current;
      pointerStartedInsideRoot = !!el && target instanceof Node && el.contains(target);
      pointerSelecting = pointerStartedInsideRoot;
      if (pointerStartedInsideRoot) {
        setPos(null);
      } else {
        clearRootSelection();
        setPos(null);
      }
    };

    const onPointerUp = () => {
      if (pointerStartedInsideRoot) {
        pointerSelecting = false;
        requestAnimationFrame(read);

        return;
      }

      requestAnimationFrame(() => {
        if (!pointerStartedInsideRoot) {
          clearRootSelection();
          setPos(null);
        }
      });
    };

    const read = () => {
      const selection = window.getSelection();
      const el = root.current;
      const keyboardSelection = !!el && el.contains(document.activeElement);
      if (pointerSelecting) {
        return setPos(null);
      }

      if (!pointerStartedInsideRoot && !keyboardSelection) {
        return setPos(null);
      }

      if (!selection || selection.isCollapsed || !el || !el.contains(selection.anchorNode) || !el.contains(selection.focusNode)) {
        return setPos(null);
      }

      const text = selection.toString().trim();
      if (!text) {
        return setPos(null);
      }

      const node = selection.anchorNode?.nodeType === Node.ELEMENT_NODE ? (selection.anchorNode as Element) : selection.anchorNode?.parentElement;
      const source = node?.closest<HTMLElement>('[data-side-chat-index]');
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      setPos({
        x: Math.min(Math.max(rect.left + rect.width / 2, 60), window.innerWidth - 60),
        y: Math.min(Math.max(rect.bottom + 8, 56), window.innerHeight - 56),
        text,
        userIndex: source?.dataset.sideChatIndex ? Number(source.dataset.sideChatIndex) : undefined,
        label: source?.dataset.sideChatLabel || copy.chat.history.label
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
    // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref; its listeners attach once
  }, []);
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
      class="fixed z-40"
      style={{ left: shownPos.x, top: shownPos.y, transform: 'translateX(-50%)' }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div
        data-state={posPresence.state}
        data-side="bottom"
        onAnimationEnd={posPresence.onAnimationEnd}
        class="popover-motion flex items-center gap-1 rounded-lg border bg-popover p-1.5 text-xs font-medium shadow-popover"
      >
        <button
          class="press flex items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent"
          onClick={() => {
            addQuote(shownPos.text);
            window.getSelection()?.removeAllRanges();
            setPos(null);
            onAdd();
          }}
        >
          <QuoteIcon size={13} />
          {copy.chat.quote.quote}
        </button>
        <span class="mx-0.5 h-4 w-px bg-border" />
        <button
          disabled={parentBusy}
          title={parentBusy ? copy.chat.quote.waitFirst : copy.chat.quote.sideTitle}
          class="press flex items-center gap-1.5 rounded-sm px-2 py-1 hover:bg-accent disabled:opacity-40"
          onClick={() => {
            const id = activeId.value;
            if (id) {
              void createSideChat(id, { type: 'chat', label: shownPos.label, quote: shownPos.text }, shownPos.userIndex);
            }

            window.getSelection()?.removeAllRanges();
            setPos(null);
          }}
        >
          <MessageSquarePlus size={13} />
          {copy.chat.quote.side}
        </button>
      </div>
    </div>
  );
}
