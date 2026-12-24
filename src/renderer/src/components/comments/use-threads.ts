import { useMemo } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Comment } from '../../../../shared/ipc';
import { contextOf, rangesFor, type QuoteContext } from './ranges';
import { useCommentsStore } from '@/components/pane-view';

/** The threads to list, their replies, and whether each quoted passage is still in the document, with the words around it. */
export function useThreads(root: RefObject<HTMLElement | null> | undefined) {
  const all = useCommentsStore().comments.value;
  const { openThreads, resolvedThreads, repliesByParent } = useMemo(() => {
    const replies = new Map<number, Comment[]>();
    const stillOpen: Comment[] = [];
    const resolved: Comment[] = [];
    for (const comment of all) {
      if (comment.parentId === null) {
        (comment.resolved ? resolved : stillOpen).push(comment);
      } else {
        const list = replies.get(comment.parentId) ?? [];
        list.push(comment);
        replies.set(comment.parentId, list);
      }
    }

    return { openThreads: stillOpen, resolvedThreads: resolved, repliesByParent: replies };
  }, [all]);
  const { foundById, contextById } = useMemo(() => {
    const found = new Map<number, boolean>();
    const contexts = new Map<number, QuoteContext | undefined>();
    if (!root) {
      return { foundById: found, contextById: contexts };
    }

    const el = root.current;
    for (const thread of [...openThreads, ...resolvedThreads]) {
      const ranges = el ? rangesFor(el, thread) : [];
      found.set(thread.id, ranges.length > 0);
      contexts.set(thread.id, contextOf(ranges));
    }

    return { foundById: found, contextById: contexts };
    // oxlint-disable-next-line react/exhaustive-deps -- recompute when the document element appears
  }, [openThreads, resolvedThreads, root?.current]);

  return { openThreads, resolvedThreads, repliesByParent, foundById, contextById };
}
