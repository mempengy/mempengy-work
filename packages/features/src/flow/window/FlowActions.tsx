import { HistoryDownloadActions } from '@mempengy/feature-api/renderer';

import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { downloadFlow } from './download';
import { useFlowHistoryOpen } from './history-state';

/** The version history and download buttons in the pane's header for a diagram. */
export function FlowActions({ threadId, docId }: { threadId: string | null; docId: number }) {
  const history = useFlowHistoryOpen();

  return (
    <HistoryDownloadActions
      downloadLabel={flowCopy.downloadJson}
      onHistory={() => (history.value = !history.value)}
      onDownload={() => void downloadFlow(threadId, docId)}
    />
  );
}
