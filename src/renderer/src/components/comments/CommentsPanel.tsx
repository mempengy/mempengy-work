import { X } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { useAnimatedPresence } from '../ui/motion';
import { CommentThread } from './CommentThread';
import { rangesFor } from './ranges';
import { commentsOpen, focusedComment, loadComments } from './store';
import { useThreads } from './use-threads';

function useCloseOnEscape() {
  useEffect(() => {
    if (!commentsOpen.value) {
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
  }, [commentsOpen.value]);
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
  const [showResolved, setShowResolved] = useState(false);
  const { threads, resolvedN, repliesByParent, foundById, contextById } = useThreads(showResolved, root);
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

  const presence = useAnimatedPresence(commentsOpen.value);
  useCloseOnEscape();

  if (!presence.mounted) {
    return null;
  }

  return (
    <div
      data-state={presence.state}
      onAnimationEnd={presence.onAnimationEnd}
      class="side-panel absolute inset-y-0 right-0 z-[45] flex w-96 max-w-full flex-col border-l bg-popover shadow-popover"
    >
      <div class="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span class="text-xs font-medium">{copy.editor.comments.title}</span>
        <Button variant="ghost" size="icon" onClick={() => (commentsOpen.value = false)}>
          <X size={14} />
        </Button>
      </div>
      <div class="scroll-y min-h-0 flex-1 space-y-3 p-3">
        {threads.length === 0 && <div class="px-2 py-6 text-center text-xs text-muted-foreground">{empty}</div>}
        {threads.map((thread) => (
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
        ))}
        {resolvedN > 0 && (
          <button class="w-full py-1 text-center text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setShowResolved(!showResolved)}>
            {copy.editor.comments.resolvedToggle(showResolved ? copy.common.hide : copy.common.show, resolvedN)}
          </button>
        )}
      </div>
    </div>
  );
}
