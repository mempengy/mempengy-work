import { HistoryDownloadActions } from '../../../src/feature-api/renderer';
import { copy } from '../../../src/feature-api/shared';
import { downloadHtml } from './download';
import { useHtmlHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a canvas. */
export function HtmlActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useHtmlHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={copy.pane.downloadCanvas}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadHtml(threadId, docId)}
    />
  );
}
