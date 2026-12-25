import { HistoryDownloadActions } from '../../../src/renderer/src/components/rightpane/HistoryDownloadActions';
import { copy } from '../../../src/themes/active';
import { downloadA2ui } from './download';
import { useA2uiHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a surface. */
export function A2uiActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useA2uiHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={copy.pane.downloadJson}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadA2ui(threadId, docId)}
    />
  );
}
