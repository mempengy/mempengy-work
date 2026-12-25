import { HistoryDownloadActions } from '../../../src/feature-api/renderer';
import { copy } from '../../../src/feature-api/shared';
import { downloadFlow } from './download';
import { useFlowHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a diagram. */
export function FlowActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useFlowHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={copy.pane.downloadJson}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadFlow(threadId, docId)}
    />
  );
}
