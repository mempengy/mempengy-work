import { History, ListTree, MessageSquare, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { ClaimNote } from '../../actors/ClaimNote';
import type { Claim } from '../../chat-slots';
import { OpenCommentCount } from '../comments/OpenCommentCount';
import { downloadArtifact, downloadPdf, downloadWord } from '../downloads';
import { Button } from '../ui/button';
import { DownloadMenu } from './DownloadMenu';
import { Tip } from '../ui/tooltip';
import { ModeMenu } from './ModeMenu';
import { usePaneThreadId } from '@/pane-context';
import { useCommentsStore, usePaneView } from '@/components/pane-view';

/** The ways to take the document out: as Markdown, as a PDF, or as a Word file. */
function DownloadButtons({ threadId, docId }: { threadId: string | null; docId: number }) {
  return (
    <DownloadMenu
      choices={[
        { label: copy.pane.downloadMarkdown, onSelect: () => void downloadArtifact(threadId, docId) },
        { label: copy.pane.downloadPdf, onSelect: () => void downloadPdf(threadId, docId) },
        { label: copy.pane.downloadWord, onSelect: () => void downloadWord(threadId, docId) }
      ]}
    />
  );
}

/** The document's own header bar below the app shell header. */
export function DocHeader({ docId, onJumpToClaim }: { docId: number; onJumpToClaim?: (claim: Claim) => void }) {
  const { commentsShown, toggleComments } = useCommentsStore();
  const { docFindOpen, historyOpen, outlineHidden, outlineListed, outlineOpen, outlineRail } = usePaneView();
  const threadId = usePaneThreadId();
  const isOutlineShown = outlineListed.value && (outlineRail.value ? !outlineHidden.value : outlineOpen.value);

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-card px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        {/* Always there, so the bar does not shift as a document's headings load. */}
        <Button
          variant="ghost"
          size="icon"
          data-popover="outline"
          className={cn(isOutlineShown && 'bg-accent text-foreground')}
          title={outlineListed.value ? copy.pane.contents : copy.pane.contentsNeeds}
          aria-label={copy.pane.contents}
          aria-pressed={isOutlineShown}
          disabled={!outlineListed.value}
          onClick={() => (outlineRail.value ? (outlineHidden.value = !outlineHidden.value) : (outlineOpen.value = !outlineOpen.value))}
        >
          <ListTree size={14} />
        </Button>
        <ClaimNote artifactId={docId} onJump={onJumpToClaim} />
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <ModeMenu docId={docId} />
        <Tip label={copy.pane.find} side="bottom">
          <Button
            variant="ghost"
            size="icon"
            data-popover="find"
            className={cn(docFindOpen.value && 'bg-accent text-foreground')}
            aria-label={copy.pane.find}
            aria-pressed={docFindOpen.value}
            onClick={() => (docFindOpen.value = !docFindOpen.value)}
          >
            <Search size={14} />
          </Button>
        </Tip>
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
        <Button
          variant="ghost"
          size="icon"
          data-popover="history"
          className={cn(historyOpen.value && 'bg-accent text-foreground')}
          title={copy.common.history.title}
          aria-label={copy.common.history.title}
          aria-pressed={historyOpen.value}
          onClick={() => (historyOpen.value = !historyOpen.value)}
        >
          <History size={14} />
        </Button>
        <DownloadButtons threadId={threadId} docId={docId} />
      </div>
    </div>
  );
}
