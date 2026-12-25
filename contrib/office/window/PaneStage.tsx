import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { goToCell } from './cell-ref';
import { PinLayer } from './PinLayer';
import { pinLabel, slideOf } from './pin-labels';
import { SlideListStyle } from './SlideListStyle';
import { goToSlide, slideQuote } from './slide-ref';
import { CommentsPanel } from '../../../src/renderer/src/components/doc-comments';
import type { ThreadGroups } from '../../../src/renderer/src/components/comments/CommentsPanel';
import { copy } from '../../../src/themes/active';
import { useCommentsStore, usePaneDom } from '../../../src/renderer/src/components/pane-view';

/** From this width a presentation has its comments beside the slide rather than over it. */
const BESIDE_WIDTH = 900;

/** Slides in order, and last the comments whose slide is gone. */
const BY_SLIDE: ThreadGroups = {
  orderOf: (thread) => slideOf(thread) || Number.MAX_SAFE_INTEGER,
  titleOf: (order) => (order === Number.MAX_SAFE_INTEGER ? copy.editor.slides.removedSlides : slideQuote(order)),
  labelOf: pinLabel
};

function useRoomBeside(root: { current: HTMLElement | null }, isDeck: boolean) {
  const { commentsDocked } = useCommentsStore();
  useEffect(() => {
    if (!isDeck || !root.current) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => (commentsDocked.value = entry.contentRect.width >= BESIDE_WIDTH));
    observer.observe(root.current);

    return () => {
      observer.disconnect();
      commentsDocked.value = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref
  }, [isDeck]);
}

interface PaneStageProps {
  threadId: string | null;
  docId: number;
  format: 'pptx' | 'xlsx';
  /** The editors: the one on screen, and one loading behind it. */
  children: ComponentChildren;
}

/** An office editor with what is laid over and beside it: its comments, and on a presentation their pucks. */
export function PaneStage({ threadId, docId, format, children }: PaneStageProps) {
  const paneDom = usePaneDom();
  const { commentsDocked, selectComment } = useCommentsStore();
  const isDeck = format === 'pptx';
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  useRoomBeside(root, isDeck);

  return (
    <div ref={root} class="relative flex min-h-0 flex-1">
      <div ref={editor} class="relative min-w-0 flex-1">
        {children}
        {isDeck && <SlideListStyle />}
        {isDeck && threadId && <PinLayer threadId={threadId} docId={docId} root={editor} />}
      </div>
      <CommentsPanel
        id={threadId}
        doc={docId}
        groups={isDeck ? BY_SLIDE : undefined}
        isBeside={isDeck && commentsDocked.value}
        onJump={(comment) => {
          if (isDeck) {
            goToSlide(paneDom(), slideQuote(slideOf(comment)));
            selectComment(comment.id);
          } else {
            void goToCell(paneDom(), comment.quote);
          }
        }}
        empty={isDeck ? copy.editor.office.commentSlideHint : copy.editor.office.commentCellHint}
      />
    </div>
  );
}
