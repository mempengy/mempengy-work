import { Download, MessageSquare } from 'lucide-preact';
import type { OfficeFormat } from '../../../src/shared/ipc';
import { copy } from '../../../src/themes/active';
import { OpenCommentCount } from '../../../src/renderer/src/components/comments/OpenCommentCount';
import { useCommentsStore } from '../../../src/renderer/src/components/pane-view';
import { downloadSheet } from '../../../src/renderer/src/components/downloads';
import { Button } from '../../../src/renderer/src/components/ui/button';

/** The comments button in the pane's header for a spreadsheet. A presentation has a header of its own, with its comments there. */
export function OfficeActions({ threadId, docId, format }: { threadId: string | null; docId: number; format?: OfficeFormat }) {
  const { commentsOpen } = useCommentsStore();
  if (format !== 'xlsx') {
    return null;
  }

  return (
    <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon"
        title={copy.pane.downloadExcel}
        aria-label={copy.pane.downloadExcel}
        onClick={() => void downloadSheet(threadId, docId)}
      >
        <Download size={14} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="relative"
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
