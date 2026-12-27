import { X } from 'lucide-preact';
import { Fragment, type ComponentChildren, type RefObject } from 'preact';
import { useEffect } from 'preact/hooks';
import { cn } from '@/lib/utils';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { useAnimatedPresence } from '../ui/motion';
import { CommentThread } from './CommentThread';
import { ResolvedThreads } from './ResolvedThreads';
import { rangesFor } from './ranges';
import { useThreads } from './use-threads';
import { useCommentsStore, usePaneDom } from '@/components/pane-view';
import { useIsPaneFocused } from '@/pane-context';

function useCloseOnEscape() {
  const { commentsOpen, commentsDocked } = useCommentsStore();
  const isFocused = useIsPaneFocused();
  useEffect(() => {
    // The column covers nothing, so Escape leaves it.
    if (!isFocused || !commentsOpen.value || commentsDocked.value) {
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
  }, [isFocused, commentsOpen.value, commentsDocked.value]);
}

/** Scrolls to the thread being looked at, as when the pane is opened on one from the chat. */
function useShowFocused(isMounted: boolean, threads: Comment[]) {
  const { focusedComment } = useCommentsStore();
  const focused = focusedComment.value;
  const paneDom = usePaneDom();
  useEffect(() => {
    paneDom().querySelector(`[data-comments] [data-thread="${focused}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [isMounted, focused, threads, paneDom]);
}

/** How threads are gathered under headings, such as by slide. */
export interface ThreadGroups {
  orderOf: (thread: Comment) => number;
  titleOf: (order: number) => string;
  labelOf: (thread: Comment) => string;
}

function GroupedThreads({ threads, groups, card }: { threads: Comment[]; groups: ThreadGroups; card: (thread: Comment) => ComponentChildren }) {
  const sorted = [...threads].sort((first, second) => groups.orderOf(first) - groups.orderOf(second) || first.id - second.id);

  return (
    <>
      {sorted.map((thread, i) => (
        <Fragment key={thread.id}>
          {(i === 0 || groups.orderOf(sorted[i - 1]) !== groups.orderOf(thread)) && (
            <div class="px-0.5 text-[11px] font-medium text-muted-foreground">{groups.titleOf(groups.orderOf(thread))}</div>
          )}
          {card(thread)}
        </Fragment>
      ))}
    </>
  );
}

/** Slide-over list of threads. Click one to jump to and emphasise its passage. */
export function CommentsPanel({
  id,
  doc,
  root,
  onJump,
  empty = copy.editor.comments.selectHint,
  groups,
  isBeside = false
}: {
  id: string | null;
  doc: number | null;
  root?: RefObject<HTMLElement | null>;
  onJump?: (comment: Comment) => void;
  empty?: string;
  groups?: ThreadGroups;
  /** It takes its own room next to what is commented on, instead of sliding over it. */
  isBeside?: boolean;
}) {
  const { commentsDocked, commentsShown, focusedComment, hideComments, loadComments } = useCommentsStore();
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
      label={groups?.labelOf(thread)}
      onJump={jump}
      onChange={reload}
    />
  );

  const presence = useAnimatedPresence(commentsShown.value && (isBeside || !commentsDocked.value));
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
      class={cn(
        'flex flex-col border-l bg-popover',
        isBeside ? 'w-80 shrink-0' : 'side-panel absolute inset-y-0 right-0 z-[45] w-96 max-w-full shadow-popover'
      )}
    >
      <div class="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span class="text-xs font-medium">{copy.editor.comments.title}</span>
        <Button variant="ghost" size="icon" onClick={hideComments}>
          <X size={14} />
        </Button>
      </div>
      {/* The gap is each block's own, so that the folded group takes no room. */}
      <div class="scroll-y min-h-0 flex-1 p-3">
        <div class="space-y-3 empty:hidden">{groups ? <GroupedThreads threads={openThreads} groups={groups} card={card} /> : openThreads.map(card)}</div>
        {openThreads.length === 0 && <div class="px-2 py-6 text-center text-xs text-muted-foreground">{empty}</div>}
        <ResolvedThreads cards={resolvedThreads.map(card)} />
      </div>
    </div>
  );
}
