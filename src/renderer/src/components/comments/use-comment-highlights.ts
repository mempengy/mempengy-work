import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';
import { api } from '@/api';
import type { Comment } from '../../../../shared/ipc';
import { findQuote } from './ranges';
import { useCommentsStore } from '@/components/pane-view';

/** The CSS Custom Highlight API's constructor, which the TypeScript DOM library does not declare yet. */
interface HighlightWindow {
  Highlight: new (...ranges: Range[]) => unknown;
}

/**
 * The comment's ranges. Its stored anchor is brought up to date on the way, but only against the document it belongs to: while
 * another is still on screen, its words could be anywhere.
 */
function place(root: HTMLElement, id: string | null, comment: Comment) {
  const found = findQuote(root, comment.quote, comment.anchor);
  if (!found) {
    return [];
  }

  const isOwnDocument = root.dataset.shownDoc === String(comment.docId);
  // Words followed through typing are not saved yet: the store moves the comment when they are.
  if (id && isOwnDocument && !found.isFollowed && JSON.stringify(found.anchor) !== JSON.stringify(comment.anchor)) {
    comment.anchor = found.anchor;
    void api.comments.anchor(id, comment.id, found.anchor, comment.quote).catch((e) => console.error('Could not save where a comment is', e));
  }

  return found.ranges;
}

/** Highlights follow the document as it is edited and as threads open or resolve. */
export function useCommentHighlights(root: RefObject<HTMLElement | null>, id: string | null) {
  const { comments, focusedComment } = useCommentsStore();
  useEffect(() => {
    const css = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const el = root.current;
    if (!css || !el) {
      return;
    }

    let timer: number | undefined;
    const paint = () => {
      const open = comments.value.filter((comment) => comment.parentId === null && !comment.resolved);
      const norm = open.filter((comment) => comment.id !== focusedComment.value).flatMap((comment) => place(el, id, comment));
      const foc = open.filter((focused) => focused.id === focusedComment.value).flatMap((comment) => place(el, id, comment));
      css.set('comment', new (window as unknown as HighlightWindow).Highlight(...norm));
      css.set('comment-focus', new (window as unknown as HighlightWindow).Highlight(...foc));
    };

    paint();
    const mo = new MutationObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(paint, 150);
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    return () => {
      mo.disconnect();
      clearTimeout(timer);
      css.delete('comment');
      css.delete('comment-focus');
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref, and the signal values are what repaint the highlights
  }, [comments.value, focusedComment.value, id]);
}
