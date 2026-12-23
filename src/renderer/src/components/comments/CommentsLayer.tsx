import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { useAnimatedPresence } from '../ui/motion';
import { CommentDraft } from './CommentDraft';
import { SelectionActions } from './SelectionActions';
import { addComment } from './add-comment';
import { anchorOfRange } from './ranges';
import { isInTitle, useBarPlacement } from './use-bar-placement';
import { useCommentHighlights } from './use-comment-highlights';
import { useFollowPassage, useSelectionTracking, type Picked } from './use-selection-tracking';

/** How much room there is under and over the bar, for the menus that hang off it. */
export interface Room {
  below: number;
  above: number;
}

type Props = {
  id: string | null;
  doc: number | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
  format?: (hold: (held: boolean) => void, room: Room) => ComponentChildren;
};

/** The selected passage and the comment being written about it. */
function useCommentDraft({ id, doc, root, wrap }: Props) {
  const [sel, setSel] = useState<Picked | null>(null);
  const [held, setHeld] = useState(false); // a field in the bar has focus, so the text selection is elsewhere for now
  const card = useRef<HTMLDivElement>(null);
  const draftField = useRef<HTMLTextAreaElement>(null);
  const [composing, setComposing] = useState(false);
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(true); // on by default: Mempengy responds and adjusts the document

  const close = () => {
    setComposing(false);
    setHeld(false);
    setText('');
    setSel(null);
  };

  useCommentHighlights(root, id);
  useSelectionTracking({ id, root, wrap, card, selection: sel, setSelection: setSel, isComposing: composing, isHeld: held, text, close });
  useFollowPassage(wrap, sel);

  // The passage stays marked while focus is in the bar's own fields.
  useEffect(() => {
    if (!CSS.highlights || !sel || !(composing || held)) {
      return;
    }

    CSS.highlights.set('pending', new Highlight(sel.range));

    return () => void CSS.highlights.delete('pending');
  }, [composing, held, sel]);

  // autoFocus does nothing for a field added after the page loaded, and typing would then replace the selected text.
  useEffect(() => {
    if (composing) {
      draftField.current?.focus();
    }
  }, [composing]);

  // Nothing carries over to another document.
  // oxlint-disable-next-line react/exhaustive-deps -- only for another document
  useEffect(() => close, [id, doc]);

  const add = async () => {
    if (!id || !doc || !sel || !text.trim()) {
      return;
    }

    const anchor = root.current ? anchorOfRange(root.current, sel.range, sel.quote) : undefined;
    await addComment({ id, doc, quote: sel.quote, anchor, body: text.trim(), isAsking: ask, onAdded: close });
  };

  return { sel, setSel, held, setHeld, card, draftField, composing, setComposing, text, setText, ask, setAsk, close, add };
}

/** The bar on a text selection (formatting, then Comment, Quote and Side chat), a composer, and highlights for open threads. */
export function CommentsLayer(props: Props) {
  const { id, doc, wrap, format } = props;
  const draft = useCommentDraft(props);
  const { sel, composing, card } = draft;

  const selPresence = useAnimatedPresence(!!sel);
  const lastSel = useRef(sel);
  if (sel) {
    lastSel.current = sel;
  }

  const shownSel = sel ?? lastSel.current;
  const placement = useBarPlacement({ card, wrap, range: shownSel?.range, isMounted: selPresence.mounted, isComposing: composing, isHeld: draft.held });
  if (!placement || !shownSel) {
    return null;
  }

  const { left, top, side, room, isGone } = placement;

  return (
    <div class={cn('pointer-events-none absolute inset-x-0 top-0 z-30', isGone && 'invisible')} style={{ transform: `translateY(${top}px)` }}>
      <div class="absolute" style={{ left, transform: 'translateX(-50%)' }}>
        <div
          ref={card}
          data-state={selPresence.state}
          data-side={side}
          onAnimationEnd={selPresence.onAnimationEnd}
          class={
            composing
              ? 'popover-motion pointer-events-auto w-80 rounded-lg border bg-popover p-2 shadow-popover'
              : 'popover-motion pointer-events-auto relative flex w-max flex-col rounded-lg border bg-popover p-1 text-xs font-medium shadow-popover'
          }
          onMouseDown={composing ? (e) => e.stopPropagation() : undefined}
        >
          {composing ? (
            <CommentDraft
              quote={shownSel.quote}
              text={draft.text}
              field={draft.draftField}
              isAsking={draft.ask}
              onText={draft.setText}
              onAsk={draft.setAsk}
              onCancel={draft.close}
              onAdd={() => void draft.add()}
            />
          ) : (
            <>
              {/* The title takes no styles. */}
              {!isInTitle(shownSel.range) && format?.(draft.setHeld, room)}
              <SelectionActions id={id} doc={doc} quote={shownSel.quote} onComment={() => draft.setComposing(true)} onDone={() => draft.setSel(null)} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
