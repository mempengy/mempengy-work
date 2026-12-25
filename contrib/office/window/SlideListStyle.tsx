import { slideOf } from './pin-labels';
import { usePinState } from './pin-state';
import { useCommentsStore, usePaneView } from '../../../src/renderer/src/components/pane-view';

/** Open comments counted on each slide's thumbnail, and the list put away from the header. The editor draws the list itself. */
export function SlideListStyle() {
  const { paneId } = usePaneView();
  const { comments } = useCommentsStore();
  const { isSlideListHidden } = usePinState();
  // A <style> applies to the whole window, so each rule names the split pane it is for.
  const editor = `[data-pane="${paneId}"] [data-testid='pptx-worker-editor']`;
  const list = `${editor} aside`;
  /** The column around the list, which the editor gives no name of its own. */
  const column = `${editor} div:has(> aside)`;
  const counts = new Map<number, number>();
  for (const comment of comments.value) {
    const slide = comment.parentId === null && !comment.resolved ? slideOf(comment) : 0;
    if (slide) {
      counts.set(slide, (counts.get(slide) ?? 0) + 1);
    }
  }

  const badges = [...counts].map(
    ([slide, count]) => `${list} button[data-slide-id]:nth-of-type(${slide}) { position: relative; }
${list} button[data-slide-id]:nth-of-type(${slide})::after { content: '${count}'; position: absolute; right: 2px; top: 2px; min-width: 16px; line-height: 16px; border-radius: 8px; font-size: 10px; text-align: center; background: var(--primary); color: var(--primary-foreground); }`
  );
  const hidden = isSlideListHidden.value ? [`${column} { display: none !important; }`] : [];

  return <style>{[...hidden, ...badges].join('\n')}</style>;
}
