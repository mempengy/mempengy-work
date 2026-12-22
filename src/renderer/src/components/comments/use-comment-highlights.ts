import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';
import { rangesFor } from './ranges';
import { comments, focusedComment } from './store';

/** The CSS Custom Highlight API's constructor, which the TypeScript DOM library does not declare yet. */
interface HighlightWindow {
  Highlight: new (...ranges: Range[]) => unknown;
}

/** Highlights follow the document as it is edited and as threads open or resolve. */
export function useCommentHighlights(root: RefObject<HTMLElement | null>, id: string | null) {
  useEffect(() => {
    const css = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const el = root.current;
    if (!css || !el) {
      return;
    }

    let timer: number | undefined;
    const paint = () => {
      const open = comments.value.filter((comment) => comment.parentId === null && !comment.resolved);
      const norm = open.filter((comment) => comment.id !== focusedComment.value).flatMap((comment) => rangesFor(el, comment.quote));
      const foc = open.filter((focused) => focused.id === focusedComment.value).flatMap((comment) => rangesFor(el, comment.quote));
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
