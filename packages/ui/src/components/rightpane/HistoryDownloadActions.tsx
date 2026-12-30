import { History, Download } from 'lucide-react';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';

interface HistoryDownloadProps {
  downloadLabel: string;
  onHistory: () => void;
  onDownload: () => void;
}

/** The two buttons of the canvas kinds: version history and download. */
export function HistoryDownloadActions({ downloadLabel, onHistory, onDownload }: HistoryDownloadProps) {
  return (
    <div className="no-drag ml-auto flex shrink-0 items-center gap-0.5">
      <Button variant="ghost" size="icon" title={copy.common.history.title} aria-label={copy.common.history.title} onClick={onHistory}>
        <History size={14} />
      </Button>
      <Button variant="ghost" size="icon" title={downloadLabel} aria-label={downloadLabel} onClick={onDownload}>
        <Download size={14} />
      </Button>
    </div>
  );
}
