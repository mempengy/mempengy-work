import { useMemo } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { Comment } from '../../../../shared/ipc';
import { rangesFor } from './ranges';
import { comments } from './store';

/** The threads to list, their replies, and whether each quoted passage is still in the document. */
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
  const foundById = useMemo(() => {
    const map = new Map<number, boolean>();
    if (!root) {
      return map;
    }

    const el = root.current;
    for (const thread of threads) {
      map.set(thread.id, !!el && rangesFor(el, thread.quote).length > 0);
    }

    return map;
    // oxlint-disable-next-line react/exhaustive-deps -- recompute when the document element appears
  }, [threads, root?.current]);

  return { threads, resolvedN, repliesByParent, foundById };
}
