import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import type { Comment } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { CommentThread } from './CommentThread';
import { useCommentsStore, usePaneDom } from '@/components/pane-view';

type Props = {
  id: string | null;
  doc: number;
  threads: Comment[];
  repliesByParent: Map<number, Comment[]>;
  selected: number | null;
};

/** The comments on removed text, as one row that opens over the column, so that they push no other card down. */
export function OrphanGroup({ id, doc, threads, repliesByParent, selected }: Props) {
  const { loadComments } = useCommentsStore();
  const paneDom = usePaneDom();
  const [isOpen, setOpen] = useState(false);
  const isSelectedHere = threads.some((thread) => thread.id === selected);

  // One picked from the chat is shown.
  useEffect(() => {
    if (!isSelectedHere) {
      return;
    }

    setOpen(true);
    const frame = requestAnimationFrame(() => paneDom().querySelector(`[data-orphan-list] [data-thread="${selected}"]`)?.scrollIntoView({ block: 'nearest' }));

    return () => cancelAnimationFrame(frame);
  }, [selected, isSelectedHere, paneDom]);

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-left text-[12px] text-muted-foreground hover:text-foreground"
        >
          <ChevronRight size={12} className={cn('transition-transform duration-200', isOpen && 'rotate-90')} aria-hidden />
          {copy.editor.comments.removedGroup(threads.length)}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="max-h-[60vh] w-[var(--radix-popover-trigger-width)] space-y-2 overflow-y-auto p-2">
        <div data-orphan-list className="space-y-2">
          {threads.map((thread) => (
            <CommentThread
              key={thread.id}
              id={id}
              thread={thread}
              replies={repliesByParent.get(thread.id) ?? []}
              isFound={false}
              onJump={() => {}}
              onChange={() => loadComments(id, doc)}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
