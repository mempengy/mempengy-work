import { MessageSquare } from 'lucide-react';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';
import { OpenCommentCount, useCommentsStore, DownloadMenu } from '@mempengy/feature-api/renderer';
import { downloadSheet } from './downloads';
import { Button } from '@mempengy/ui/components/ui/button';

/** The comments button in the pane's header for a spreadsheet. A presentation has a header of its own, with its comments there. */
export function OfficeActions({ threadId, docId, format }: { threadId: string | null; docId: number; format?: string }) {
  const { commentsOpen } = useCommentsStore();
  if (format !== 'xlsx') {
    return null;
  }

  return (
    <div className="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <DownloadMenu choices={[{ label: officeCopy.downloadExcel, onSelect: () => void downloadSheet(threadId, docId) }]} />
      <Button
        variant="ghost"
        size="icon"
        className="relative"
        title={copy.pane.comments}
        aria-label={copy.pane.comments}
        onClick={() => (commentsOpen.value = !commentsOpen.value)}
      >
        <MessageSquare size={14} />
        <OpenCommentCount />
      </Button>
    </div>
  );
}
