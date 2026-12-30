import { MessageSquare, PanelLeft } from 'lucide-react';
import { usePinState } from './pin-state';
import { cn, OpenCommentCount, DownloadMenu, downloadPdf, usePaneThreadId, useCommentsStore } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';
import { downloadDeck } from './downloads';
import { Button } from '@mempengy/ui/components/ui/button';
import { useSlidePosition } from './use-deck-view';

/** The presentation's own header bar, as a document has. */
export function PptxHeader({ docId }: { docId: number }) {
  const { commentsShown, toggleComments } = useCommentsStore();
  const { isSlideListHidden } = usePinState();
  const threadId = usePaneThreadId();
  const { slide, count } = useSlidePosition();

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-card px-3">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className={cn(!isSlideListHidden.value && 'bg-accent text-foreground')}
          title={officeCopy.slides.slideList}
          aria-label={officeCopy.slides.slideList}
          aria-pressed={!isSlideListHidden.value}
          onClick={() => (isSlideListHidden.value = !isSlideListHidden.value)}
        >
          <PanelLeft size={14} />
        </Button>
        {slide > 0 && <span className="truncate text-xs text-muted-foreground tabular-nums">{officeCopy.slides.position(slide, count)}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          className={cn('relative', commentsShown.value && 'bg-accent text-foreground')}
          title={copy.pane.comments}
          aria-label={copy.pane.comments}
          aria-pressed={commentsShown.value}
          onClick={toggleComments}
        >
          <MessageSquare size={14} />
          <OpenCommentCount />
        </Button>
        <DownloadMenu
          choices={[
            { label: officeCopy.downloadPowerPoint, onSelect: () => void downloadDeck(threadId, docId) },
            { label: copy.pane.downloadPdf, onSelect: () => void downloadPdf(threadId, docId) }
          ]}
        />
      </div>
    </div>
  );
}
