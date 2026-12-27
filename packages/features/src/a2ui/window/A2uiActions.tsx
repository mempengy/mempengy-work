import { HistoryDownloadActions } from '@mempengy/feature-api/renderer';

import { copy as a2uiCopy } from '@mempengy/shared/features/a2ui/copy';
import { downloadA2ui } from './download';
import { useA2uiHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a surface. */
export function A2uiActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useA2uiHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={a2uiCopy.downloadJson}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadA2ui(threadId, docId)}
    />
  );
}
