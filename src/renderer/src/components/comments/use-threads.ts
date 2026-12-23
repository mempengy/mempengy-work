import { useMemo } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Comment } from '../../../../shared/ipc';
import { contextOf, rangesFor, type QuoteContext } from './ranges';
import { comments } from './store';

/** The threads to list, their replies, and whether each quoted passage is still in the document, with the words around it. */
export function useThreads(showResolved: boolean, root: RefObject<HTMLElement | null> | undefined) {
  const all = comments.value;
  const { threads, resolvedN, repliesByParent } = useMemo(() => {
    const replies = new Map<number, Comment[]>();
    const top: Comment[] = [];
    let resolved = 0;
    for (const comment of all) {
      if (comment.parentId === null) {
        if (comment.resolved) {
          resolved++;
        }

        if (showResolved || !comment.resolved) {
          top.push(comment);
        }
      } else {
        const list = replies.get(comment.parentId) ?? [];
        list.push(comment);
        replies.set(comment.parentId, list);
      }
    }

    return { threads: top, resolvedN: resolved, repliesByParent: replies };
  }, [all, showResolved]);
  const { foundById, contextById } = useMemo(() => {
    const found = new Map<number, boolean>();
    const contexts = new Map<number, QuoteContext | undefined>();
    if (!root) {
      return { foundById: found, contextById: contexts };
    }

    const el = root.current;
    for (const thread of threads) {
      const ranges = el ? rangesFor(el, thread) : [];
      found.set(thread.id, ranges.length > 0);
      contexts.set(thread.id, contextOf(ranges));
    }

    return { foundById: found, contextById: contexts };
    // oxlint-disable-next-line react/exhaustive-deps -- recompute when the document element appears
  }, [threads, root?.current]);

  return { threads, resolvedN, repliesByParent, foundById, contextById };
}
