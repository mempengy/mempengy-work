import { ChevronLeft, ChevronRight, PanelRight, X } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { CommentThread } from './CommentThread';
import { FloatingCard } from './FloatingCard';
import { useCommentHover } from './use-comment-hover';
import { useFollowPassage } from './use-selection-tracking';
import { useCommentsStore, usePaneDom } from '@/components/pane-view';

type Props = {
  id: string | null;
  doc: number | null;
  root: RefObject<HTMLElement | null>;
  wrap: RefObject<HTMLElement | null>;
  isOff: boolean;
};

/** Marks the thread being looked at, in the text and in the pane, for as long as it is. */
function useFocus(threadId: number | undefined) {
  const { commentsShown, focusedComment } = useCommentsStore();
  const paneDom = usePaneDom();

  useEffect(() => {
    if (threadId === undefined) {
      return;
    }

    const before = focusedComment.value;
    focusedComment.value = threadId;
    if (commentsShown.value) {
      paneDom().querySelector(`[data-comments] [data-thread="${threadId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    return () => {
      if (focusedComment.value === threadId) {
        focusedComment.value = before;
      }
    };
  }, [threadId, commentsShown, focusedComment, paneDom]);
}

type PagerProps = { index: number; count: number; onPage: (index: number) => void };

/** Which of the threads on these words is shown. */
function ThreadPager({ index, count, onPage }: PagerProps) {
  if (count < 2) {
    return null;
  }

  return (
    <>
      <Button variant="ghost" size="icon" aria-label={copy.editor.comments.previousThread} onClick={() => onPage((index + count - 1) % count)}>
        <ChevronLeft size={12} />
      </Button>
      <span>{copy.editor.comments.threadOf(index + 1, count)}</span>
      <Button variant="ghost" size="icon" aria-label={copy.editor.comments.nextThread} onClick={() => onPage((index + 1) % count)}>
        <ChevronRight size={12} />
      </Button>
    </>
  );
}

/** The ways out of the card: to the pane, or away. */
function CardExits({ onClose }: { onClose: () => void }) {
  const { showComments } = useCommentsStore();

  return (
    <div class="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={copy.editor.comments.openInPane}
        title={copy.editor.comments.openInPane}
        onClick={() => {
          showComments();
          onClose();
        }}
      >
        <PanelRight size={12} />
      </Button>
      <Button variant="ghost" size="icon" aria-label={copy.common.close} onClick={onClose}>
        <X size={12} />
      </Button>
    </div>
  );
}

const repliesTo = (comments: Comment[], thread: Comment) => comments.filter((comment) => comment.parentId === thread.id);

/** The comments on the passage under the pointer. With the pane open, the thread there is marked instead. */
export function CommentPreview({ id, doc, root, wrap, isOff }: Props) {
  const { comments, commentsShown, loadComments } = useCommentsStore();
  const card = useRef<HTMLDivElement>(null);
  const { passage, isPinned, close } = useCommentHover({ root, card, isOff });
  const [index, setIndex] = useState(0);
  const threads = comments.value.filter((comment) => !comment.resolved && passage?.threadIds.includes(comment.id));
  const thread = threads[Math.min(index, threads.length - 1)];
  useEffect(() => setIndex(0), [passage]);
  useFocus(thread?.id);
  useFollowPassage(wrap, passage);
  // The card keeps what it showed while it fades.
  const last = useRef(thread);
  if (thread) {
    last.current = thread;
  }

  const shown = last.current;

  return (
    <FloatingCard passage={thread && !commentsShown.value ? passage : null} wrap={wrap} card={card} isPinned={isPinned} class="w-80 p-2.5">
      {() =>
        shown && (
          <div class="max-h-[28rem] overflow-y-auto">
            <CommentThread
              key={shown.id}
              id={id}
              thread={shown}
              replies={repliesTo(comments.value, shown)}
              isFound
              card={{
                lead: <ThreadPager index={Math.max(threads.indexOf(shown), 0)} count={threads.length} onPage={setIndex} />,
                trail: <CardExits onClose={close} />,
                hasPager: threads.length >= 2
              }}
              onJump={() => {}}
              onChange={() => loadComments(id, doc)}
            />
          </div>
        )
      }
    </FloatingCard>
  );
}
