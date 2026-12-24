import { X } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect } from 'preact/hooks';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { useAnimatedPresence } from '../ui/motion';
import { CommentThread } from './CommentThread';
import { ResolvedThreads } from './ResolvedThreads';
import { rangesFor } from './ranges';
import { commentsDocked, commentsOpen, commentsShown, focusedComment, hideComments, loadComments } from './store';
import { useThreads } from './use-threads';

function useCloseOnEscape() {
  useEffect(() => {
    // The column covers nothing, so Escape leaves it.
    if (!commentsOpen.value || commentsDocked.value) {
      return;
    }

    const key = (e: KeyboardEvent) => {
      // A reply being typed keeps the panel, and so does an Escape that a menu has taken.
      if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLTextAreaElement).value) {
        commentsOpen.value = false;
      }
    };

    document.addEventListener('keydown', key);

    return () => document.removeEventListener('keydown', key);
    // oxlint-disable-next-line react/exhaustive-deps -- reading the signal here re-runs the effect when the panel opens
  }, [commentsOpen.value, commentsDocked.value]);
}

/** Scrolls to the thread being looked at, as when the pane is opened on one from the chat. */
function useShowFocused(isMounted: boolean, threads: Comment[]) {
  const focused = focusedComment.value;
  useEffect(() => {
    document.querySelector(`[data-comments] [data-thread="${focused}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [isMounted, focused, threads]);
}

/** Slide-over list of threads. Click one to jump to and emphasise its passage. */
export function CommentsPanel({
  id,
  doc,
  root,
  onJump,
  empty = copy.editor.comments.selectHint
}: {
  id: string | null;
  doc: number | null;
  root?: RefObject<HTMLElement | null>;
  onJump?: (comment: Comment) => void;
  empty?: string;
}) {
  const { openThreads, resolvedThreads, repliesByParent, foundById, contextById } = useThreads(root);
  const reload = () => loadComments(id, doc);

  const jump = (comment: Comment) => {
    focusedComment.value = comment.id;
    if (onJump) {
      return onJump(comment);
    }

    const el = root?.current;
    const range = el && rangesFor(el, comment)[0];
    (range?.startContainer.parentElement as HTMLElement | undefined)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const card = (thread: Comment) => (
    <CommentThread
      key={thread.id}
      id={id}
      thread={thread}
      replies={repliesByParent.get(thread.id) ?? []}
      isFound={!root || (foundById.get(thread.id) ?? false)}
      context={contextById.get(thread.id)}
      onJump={jump}
      onChange={reload}
    />
  );

  const presence = useAnimatedPresence(commentsShown.value && !commentsDocked.value);
  useCloseOnEscape();
  useShowFocused(presence.mounted, openThreads);

  if (!presence.mounted) {
    return null;
  }

  return (
    <div
      data-state={presence.state}
      onAnimationEnd={presence.onAnimationEnd}
      data-comments
      class="side-panel absolute inset-y-0 right-0 z-[45] flex w-96 max-w-full flex-col border-l bg-popover shadow-popover"
    >
      <div class="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span class="text-xs font-medium">{copy.editor.comments.title}</span>
        <Button variant="ghost" size="icon" onClick={hideComments}>
          <X size={14} />
        </Button>
      </div>
      {/* The gap is each block's own, so that the folded group takes no room. */}
      <div class="scroll-y min-h-0 flex-1 p-3">
        <div class="space-y-3 empty:hidden">{openThreads.map(card)}</div>
        {openThreads.length === 0 && <div class="px-2 py-6 text-center text-xs text-muted-foreground">{empty}</div>}
        <ResolvedThreads cards={resolvedThreads.map(card)} />
      </div>
    </div>
  );
}
