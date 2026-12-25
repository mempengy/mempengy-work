import { Download, FileText, FileType, History, ListTree, MessageSquare, Search } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';
import { ClaimNote } from '../../actors/ClaimNote';
import type { Claim } from '../../chat-slots';
import { OpenCommentCount } from '../comments/OpenCommentCount';
import { downloadArtifact, downloadPdf, downloadWord } from '../downloads';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { ModeMenu } from './ModeMenu';
import { usePaneThreadId } from '@/pane-context';
import { useCommentsStore, usePaneView } from '@/components/pane-view';

/** The ways to take the document out: as Markdown, as a Word file, or as a PDF. */
function DownloadButtons({ threadId, docId }: { threadId: string | null; docId: number }) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        title={copy.pane.downloadMarkdown}
        aria-label={copy.pane.downloadMarkdown}
        onClick={() => void downloadArtifact(threadId, docId)}
      >
        <Download size={14} />
      </Button>
      <Button variant="ghost" size="icon" title={copy.pane.downloadWord} aria-label={copy.pane.downloadWord} onClick={() => void downloadWord(threadId, docId)}>
        <FileText size={14} />
      </Button>
      <Button variant="ghost" size="icon" title={copy.pane.downloadPdf} aria-label={copy.pane.downloadPdf} onClick={() => void downloadPdf(threadId, docId)}>
        <FileType size={14} />
      </Button>
    </>
  );
}

/** The document's own header bar below the app shell header. */
export function DocHeader({ docId, onJumpToClaim }: { docId: number; onJumpToClaim?: (claim: Claim) => void }) {
  const { commentsShown, toggleComments } = useCommentsStore();
  const { docFindOpen, historyOpen, outlineHidden, outlineListed, outlineOpen, outlineRail } = usePaneView();
  const threadId = usePaneThreadId();
  const isOutlineShown = outlineListed.value && (outlineRail.value ? !outlineHidden.value : outlineOpen.value);

  return (
    <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-card px-3">
      <div class="flex min-w-0 items-center gap-1.5">
        {/* Always there, so the bar does not shift as a document's headings load. */}
        <Button
          variant="ghost"
          size="icon"
          data-popover="outline"
          class={cn(isOutlineShown && 'bg-accent text-foreground')}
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
      <div class="flex shrink-0 items-center gap-0.5">
        <ModeMenu docId={docId} />
        <Tip label={copy.pane.find} side="bottom">
          <Button
            variant="ghost"
            size="icon"
            data-popover="find"
            class={cn(docFindOpen.value && 'bg-accent text-foreground')}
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
          data-popover="history"
          class={cn(historyOpen.value && 'bg-accent text-foreground')}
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
