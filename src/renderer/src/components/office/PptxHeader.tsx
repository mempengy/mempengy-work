import { Download, MessageSquare, PanelLeft } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';
import { OpenCommentCount } from '../comments/OpenCommentCount';
import { downloadDeck } from '../downloads';
import { Button } from '../ui/button';
import { useSlidePosition } from './use-deck-view';
import { usePaneThreadId } from '@/pane-context';
import { useCommentsStore, usePinState } from '@/components/pane-view';

/** The presentation's own header bar, as a document has. */
export function PptxHeader({ docId }: { docId: number }) {
  const { commentsShown, toggleComments } = useCommentsStore();
  const { isSlideListHidden } = usePinState();
  const threadId = usePaneThreadId();
  const { slide, count } = useSlidePosition();

  return (
    <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-card px-3">
      <div class="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          class={cn(!isSlideListHidden.value && 'bg-accent text-foreground')}
          title={copy.editor.slides.slideList}
          aria-label={copy.editor.slides.slideList}
          aria-pressed={!isSlideListHidden.value}
          onClick={() => (isSlideListHidden.value = !isSlideListHidden.value)}
        >
          <PanelLeft size={14} />
        </Button>
        {slide > 0 && <span class="truncate text-xs text-muted-foreground tabular-nums">{copy.editor.slides.position(slide, count)}</span>}
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          class={cn('relative', commentsShown.value && 'bg-accent text-foreground')}
          title={copy.pane.comments}
          aria-label={copy.pane.comments}
          aria-pressed={commentsShown.value}
          onClick={toggleComments}
        >
          <MessageSquare size={14} />
          <OpenCommentCount />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title={copy.editor.slides.download}
          aria-label={copy.editor.slides.download}
          onClick={() => void downloadDeck(threadId, docId)}
        >
          <Download size={14} />
        </Button>
      </div>
    </div>
  );
}
