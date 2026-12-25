import { X } from 'lucide-preact';
import { usePinState } from './pin-state';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { api } from '../../../src/renderer/src/api';
import type { Comment } from '../../../src/shared/ipc';
import type { Point } from '../../../src/shared/slide-pin';
import { copy } from '../../../src/themes/active';
import { CommentDraft } from '../../../src/renderer/src/components/comments/CommentDraft';
import { CommentThread } from '../../../src/renderer/src/components/comments/CommentThread';
import { addComment } from '../../../src/renderer/src/components/comments/add-comment';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '../../../src/renderer/src/components/ui/popover';
import { placeOf } from './pin-labels';
import { slideQuote } from './slide-ref';
import type { useCanvasBox } from './use-deck-view';
import type { CommentsStore } from '../../../src/renderer/src/components/comments/store';
import { useCommentsStore } from '../../../src/renderer/src/components/pane-view';

/** The boxes that open beside a puck: the thread it belongs to, or the field for a new comment. */

type SlideBox = NonNullable<ReturnType<typeof useCanvasBox>>;

/** The puck is as large as this, and its lower left corner is the spot. */
const PUCK_SIZE = 28;
/** A card's width and its gap from the puck. */
const CARD_ROOM = 302;

/** Beside the puck where there is room for it, and otherwise under or over it, where it can be slid along. */
function sideFor(at: Point, box: SlideBox) {
  const spot = box.left + at.x * box.width;
  if (spot >= CARD_ROOM || box.room - spot - PUCK_SIZE >= CARD_ROOM) {
    return 'right';
  }

  return at.y < 0.5 ? 'bottom' : 'top';
}

interface CardProps {
  at: Point;
  box: SlideBox;
  onDismiss: () => void;
  /** Whether a press elsewhere leaves it open, as when it holds words not yet sent. */
  isKept?: boolean;
  /** The editor, which the card stays inside. */
  within: Element | null;
  children: ComponentChildren;
}

/** A popover beside the puck, on whichever side the editor has room for, and never taller than the editor. */
function CardBeside({ at, box, onDismiss, isKept, within, children }: CardProps) {
  const stayOpen = (e: Event) => {
    // Focus moves on its own as the editor redraws, and a puck opens and closes its own card.
    if (isKept || e.type.endsWith('focusOutside') || (e.target as Element).closest('[data-pin-puck]')) {
      e.preventDefault();
    }
  };

  return (
    <Popover open onOpenChange={(isOpen) => !isOpen && onDismiss()}>
      <PopoverAnchor asChild>
        <div
          class="absolute"
          style={{ left: box.left + at.x * box.width, top: box.top + at.y * box.height - PUCK_SIZE, width: PUCK_SIZE, height: PUCK_SIZE }}
        />
      </PopoverAnchor>
      <PopoverContent
        side={sideFor(at, box)}
        collisionBoundary={within}
        collisionPadding={8}
        class="max-h-[var(--radix-popover-content-available-height)] overflow-auto p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={stayOpen}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

interface DraftCardProps {
  threadId: string;
  docId: number;
  slide: number;
  at: Point;
  box: SlideBox;
  within: Element | null;
}

export function DraftCard({ threadId, docId, slide, at, box, within }: DraftCardProps) {
  const store = useCommentsStore();
  const { cancelPlacing } = usePinState();
  const [text, setText] = useState('');
  const add = async (spot: { slide: number; at?: Point }) => {
    if (text.trim()) {
      await addComment({ store, id: threadId, doc: docId, quote: slideQuote(slide), spot, body: text.trim(), onAdded: cancelPlacing });
    }
  };

  return (
    <CardBeside at={at} box={box} within={within} onDismiss={cancelPlacing} isKept={!!text.trim()}>
      <CommentDraft
        quote={copy.editor.slides.where(slideQuote(slide), placeOf(at))}
        text={text}
        onText={setText}
        onCancel={cancelPlacing}
        onAdd={() => void add({ slide, at })}
        extra={
          <Button variant="ghost" size="sm" class="mr-auto px-1 text-muted-foreground" disabled={!text.trim()} onClick={() => void add({ slide })}>
            {copy.editor.slides.wholeInstead}
          </Button>
        }
      />
    </CardBeside>
  );
}

interface ThreadCardProps {
  threadId: string;
  thread: Comment;
  replies: Comment[];
  box: SlideBox;
  within: Element | null;
}

export function ThreadCard({ threadId, thread, replies, box, within }: ThreadCardProps) {
  const { loadComments, selectComment } = useCommentsStore();
  const close = (
    <Button variant="ghost" size="icon" title={copy.common.close} aria-label={copy.common.close} onClick={() => selectComment(null)}>
      <X size={14} />
    </Button>
  );

  return (
    <CardBeside at={thread.pin!.at!} box={box} within={within} onDismiss={() => selectComment(null)}>
      <CommentThread
        id={threadId}
        thread={thread}
        replies={replies}
        isFound
        card={{ lead: null, trail: close }}
        onJump={() => {}}
        onChange={() => loadComments(threadId, thread.docId)}
      />
    </CardBeside>
  );
}

/** Keeps a dragged puck where it was let go. The agent is not asked again. */
export async function movePin({ loadComments }: CommentsStore, threadId: string, comment: Comment, spot: { slide: number; at: Point }) {
  await api.comments.pin(threadId, comment.id, spot);
  await loadComments(threadId, comment.docId);
}
