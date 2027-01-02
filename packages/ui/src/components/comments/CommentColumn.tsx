import { useEffect, useMemo, useRef, useState, type AnimationEvent as ReactAnimationEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { CommentThread } from './CommentThread';
import { OrphanGroup } from './OrphanGroup';
import { passageAt } from './passage-at';
import { EDGE_GAP } from './place-cards';
import { rangesFor } from './ranges';
import { useCardPositions } from './use-card-positions';
import { useHeightMotion } from './use-height-motion';
import { useThreads } from './use-threads';
import { useCommentsStore } from '@/components/pane-view';
import { useIsPaneFocused } from '@/pane-context';

type Props = {
  id: string | null;
  doc: number;
  root: RefObject<HTMLElement | null>;
  state?: 'open' | 'closed';
  onAnimationEnd?: (e: ReactAnimationEvent) => void;
};

/** A click on commented words selects their thread, a click elsewhere in the text or Escape lets it go. */
function useSelectFromText(root: RefObject<HTMLElement | null>) {
  const { comments, selectComment } = useCommentsStore();
  const isFocused = useIsPaneFocused();
  useEffect(() => {
    const click = (e: PointerEvent) => {
      const body = root.current;
      if (body?.contains(e.target as Node) && window.getSelection()?.isCollapsed) {
        selectComment(passageAt(body, e, comments.value)?.threadIds[0] ?? null);
      }
    };

    const key = (e: KeyboardEvent) => {
      // A reply being typed keeps its thread, and so does an Escape that a menu has taken.
      if (isFocused && e.key === 'Escape' && !e.defaultPrevented && !(e.target as HTMLTextAreaElement).value) {
        selectComment(null);
      }
    };

    document.addEventListener('pointerup', click);
    document.addEventListener('keydown', key);

    return () => {
      document.removeEventListener('pointerup', click);
      document.removeEventListener('keydown', key);
    };
  }, [root, comments, selectComment, isFocused]);
}

type CardProps = { threadId: number; top: number | undefined; children: ReactNode };

/**
 * Where one card sits. Every card is drawn so that it can be measured; one without a place yet stays out of sight. It fades in
 * where it belongs, and only after that does it glide when it has to move.
 */
function ColumnCard({ threadId, top, children }: CardProps) {
  const card = useRef<HTMLDivElement>(null);
  const [isSettled, setSettled] = useState(false);
  useHeightMotion(card);
  const isPlaced = top !== undefined;

  useEffect(() => {
    if (!isPlaced) {
      return;
    }

    const frame = requestAnimationFrame(() => setSettled(true));

    return () => cancelAnimationFrame(frame);
  }, [isPlaced]);

  return (
    <div
      ref={card}
      data-card={threadId}
      className={cn('absolute left-2 right-3', isPlaced ? 'enter-soft' : 'invisible', isSettled && 'transition-[top] duration-200 ease-[var(--ease)]')}
      style={{ top: top ?? 0 }}
    >
      {children}
    </div>
  );
}

/** Comment cards level with the words they are on. It is drawn inside the scrolling page, so it moves with the text. */
export function CommentColumn({ id, doc, root, state, onAnimationEnd }: Props) {
  const { comments, loadComments, selectComment, selectedComment } = useCommentsStore();
  const column = useRef<HTMLDivElement>(null);
  const { openThreads, repliesByParent } = useThreads(root);
  const selected = selectedComment.value;
  const { placed, orphans, orphanTop, height } = useCardPositions({ root, column, threads: openThreads, selected });
  const topById = useMemo(() => new Map(placed.map((entry) => [entry.thread.id, entry.top])), [placed]);
  const orphanIds = new Set(orphans.map((thread) => thread.id));
  useSelectFromText(root);

  // A thread picked from the chat may be far down the page. Words already in view do not move.
  useEffect(() => {
    const thread = comments.value.find((comment) => comment.id === selected);
    const range = thread && root.current && rangesFor(root.current, thread)[0];
    // A thread whose words are gone is in the row at the top of the page.
    const target = range ? range.startContainer.parentElement : thread && column.current?.querySelector('[data-orphans]');
    target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected, root, comments]);

  return (
    <div
      ref={column}
      data-comments
      data-state={state}
      onAnimationEnd={onAnimationEnd}
      className="side-panel absolute right-0 top-0 w-80"
      style={{ height: height && height + EDGE_GAP }}
    >
      {orphans.length > 0 && (
        <div data-orphans className={cn('absolute left-2 right-3', orphanTop === undefined ? 'invisible' : 'enter-soft')} style={{ top: orphanTop ?? 0 }}>
          <OrphanGroup id={id} doc={doc} threads={orphans} repliesByParent={repliesByParent} selected={selected} />
        </div>
      )}
      {openThreads
        .filter((thread) => !orphanIds.has(thread.id))
        .map((thread) => (
          <ColumnCard key={thread.id} threadId={thread.id} top={topById.get(thread.id)}>
            <CommentThread
              id={id}
              thread={thread}
              replies={repliesByParent.get(thread.id) ?? []}
              isFound
              aligned={{ isSelected: thread.id === selected }}
              onJump={() => selectComment(thread.id)}
              onChange={() => loadComments(id, doc)}
            />
          </ColumnCard>
        ))}
    </div>
  );
}

/** The resolved threads, folded away: they need no place beside the text. */
export function ResolvedPill({ id, doc, root }: Props) {
  const { loadComments } = useCommentsStore();
  const { resolvedThreads, repliesByParent, foundById, contextById } = useThreads(root);
  if (!resolvedThreads.length) {
    return null;
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="absolute bottom-2 right-3 z-20 rounded-full border bg-popover px-3 py-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {copy.editor.comments.resolvedCount(resolvedThreads.length)}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="max-h-[60vh] w-80 space-y-3 overflow-y-auto p-2">
        {resolvedThreads.map((thread) => (
          <CommentThread
            key={thread.id}
            id={id}
            thread={thread}
            replies={repliesByParent.get(thread.id) ?? []}
            isFound={foundById.get(thread.id) ?? false}
            context={contextById.get(thread.id)}
            onJump={() => {}}
            onChange={() => loadComments(id, doc)}
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}
