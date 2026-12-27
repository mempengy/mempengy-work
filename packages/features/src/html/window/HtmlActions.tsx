import { HistoryDownloadActions } from '@mempengy/feature-api/renderer';

import { copy as htmlCopy } from '@mempengy/shared/features/html/copy';
import { downloadHtml } from './download';
import { useHtmlHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a canvas. */
export function HtmlActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useHtmlHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={htmlCopy.downloadCanvas}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadHtml(threadId, docId)}
    />
  );
}
