import { X } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { api } from '@/api';
import type { Comment } from '../../../../shared/ipc';
import type { Point } from '../../../../shared/slide-pin';
import { copy } from '../../../../themes/active';
import { CommentDraft } from '../comments/CommentDraft';
import { CommentThread } from '../comments/CommentThread';
import { addComment } from '../comments/add-comment';
import { loadComments, selectComment } from '../comments/store';
import { Button } from '../ui/button';
import { placeOf } from './pin-labels';
import { cancelPlacing } from './pin-state';
import { slideQuote } from './slide-ref';
import type { useCanvasBox } from './use-deck-view';

/** The boxes that open beside a puck: the thread it belongs to, or the field for a new comment. */

type SlideBox = NonNullable<ReturnType<typeof useCanvasBox>>;

const CARD_WIDTH = 288;

/** To the right of the spot, or to its left where there is no room. */
function CardBeside({ at, box, children }: { at: Point; box: SlideBox; children: ComponentChildren }) {
  const spot = box.left + at.x * box.width;
  const left = spot + 36 + CARD_WIDTH > box.room ? spot - CARD_WIDTH - 10 : spot + 36;

  return (
    <div
      class="pointer-events-auto absolute z-10 max-h-[60%] overflow-auto rounded-lg border bg-popover p-3 shadow-popover"
      style={{ width: CARD_WIDTH, left: Math.max(4, left), top: Math.max(4, box.top + at.y * box.height - 40) }}
    >
      {children}
    </div>
  );
}

interface DraftCardProps {
  threadId: string;
  docId: number;
  slide: number;
  at: Point;
  box: SlideBox;
}

export function DraftCard({ threadId, docId, slide, at, box }: DraftCardProps) {
  const [text, setText] = useState('');
  const add = async (spot: { slide: number; at?: Point }) => {
    if (text.trim()) {
      await addComment({ id: threadId, doc: docId, quote: slideQuote(slide), spot, body: text.trim(), onAdded: cancelPlacing });
    }
  };

  return (
    <CardBeside at={at} box={box}>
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
}

export function ThreadCard({ threadId, thread, replies, box }: ThreadCardProps) {
  const close = (
    <Button variant="ghost" size="icon" title={copy.common.close} aria-label={copy.common.close} onClick={() => selectComment(null)}>
      <X size={14} />
    </Button>
  );

  return (
    <CardBeside at={thread.pin!.at!} box={box}>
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
export async function movePin(threadId: string, comment: Comment, spot: { slide: number; at: Point }) {
  await api.comments.pin(threadId, comment.id, spot);
  await loadComments(threadId, comment.docId);
}
