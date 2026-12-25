import { HistoryDownloadActions } from '../../../src/renderer/src/components/rightpane/HistoryDownloadActions';
import { copy } from '../../../src/themes/active';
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
