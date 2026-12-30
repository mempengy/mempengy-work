import { Waiting } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { liveProgress, reviewApi } from './state';

/** How far an AI review has got, with Stop. Reads the progress itself, so a finding arriving redraws this and nothing else. */
export function ProgressPill({ sessionId }: { sessionId: string }) {
  const progress = liveProgress.value?.sessionId === sessionId ? liveProgress.value : null;
  if (!progress) {
    return null;
  }

  const percent = Math.max(8, Math.min(95, Math.round(((progress.analyzedFiles + 0.5) / Math.max(1, progress.totalFiles)) * 100)));
  const label =
    progress.phase === 'syncing'
      ? copy.progress.syncing
      : progress.phase === 'synthesizing'
        ? copy.progress.synthesizing
        : copy.diff.reviewingProgress(Math.min(progress.analyzedFiles + 1, progress.totalFiles), progress.totalFiles);

  return (
    <div className="cr-chip-in flex h-7 shrink-0 items-center gap-2 rounded-md border bg-secondary pl-2 pr-1 text-xs">
      <Waiting size={15} />
      <span className="tabular-nums">{label}</span>
      <div className="h-1 w-16 overflow-hidden rounded-full bg-border">
        <div className="h-full rounded-full bg-primary transition-[width] duration-300 ease-[var(--ease)]" style={{ width: `${percent}%` }} />
      </div>
      {progress.findingIds.length > 0 && (
        <Badge key={progress.findingIds.length} variant="danger" shape="count" className="cr-chip-in">
          {progress.findingIds.length}
        </Badge>
      )}
      <Button variant="ghost" size="xs" onClick={() => void reviewApi.cancelReviewRun(progress.runId)}>
        {copy.thread.stop}
      </Button>
    </div>
  );
}
