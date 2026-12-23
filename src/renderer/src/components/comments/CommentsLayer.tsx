import type { ComponentChildren, RefObject } from 'preact';
import { useRef } from 'preact/hooks';
import { CommentDraft } from './CommentDraft';
import { FloatingCard, type Room } from './FloatingCard';
import { SelectionActions } from './SelectionActions';
import { isInTitle } from './use-bar-placement';
import { useCommentDraft } from './use-comment-draft';

export type { Room };

type Props = {
  id: string | null;
  doc: number | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
  format?: (hold: (held: boolean) => void, room: Room) => ComponentChildren;
};

/** The mention menu's height, which has to fit under the composer for the menu to open there. */
const MENU_HEIGHT = 200;

/**
 * The bar on a text selection (formatting, then Comment, Quote and Side chat), the composer that Comment opens in its place, and
 * highlights for open threads.
 */
export function CommentsLayer(props: Props) {
  const { id, doc, wrap, format } = props;
  const draft = useCommentDraft(props);
  const { passage } = draft;
  // The composer keeps its words while it fades out.
  const shownText = useRef(draft.text);
  if (passage) {
    shownText.current = draft.text;
  }

  return (
    <>
      <FloatingCard
        passage={passage ? null : draft.selection}
        wrap={wrap}
        card={draft.bar}
        isPinned={draft.isHeld}
        class="relative flex w-max flex-col p-1 text-xs font-medium"
      >
        {({ passage: selected, room }) => (
          <>
            {/* The title takes no styles. */}
            {!isInTitle(selected.range) && format?.(draft.setHeld, room)}
            <SelectionActions id={id} doc={doc} quote={selected.quote} onComment={draft.start} onDone={() => draft.setSelection(null)} />
          </>
        )}
      </FloatingCard>
      <FloatingCard passage={passage} wrap={wrap} card={draft.composer} isPinned class="w-80 p-2" onMouseDown={(e) => e.stopPropagation()}>
        {({ passage: commented, side, room }) => (
          <CommentDraft
            quote={commented.quote}
            text={shownText.current}
            menu={side === 'bottom' && room.below >= MENU_HEIGHT ? 'below' : 'above'}
            onText={draft.setText}
            onCancel={draft.cancel}
            onAdd={() => void draft.add()}
          />
        )}
      </FloatingCard>
    </>
  );
}
