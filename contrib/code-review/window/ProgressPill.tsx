import { Loader2 } from 'lucide-preact';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { copy } from '../copy';
import { liveProgress, reviewApi } from './state';

/** How far an AI review has got, with Stop. Reads the progress itself, so a finding arriving redraws this and nothing else. */
export function ProgressPill({ sessionId }: { sessionId: string }) {
  const progress = liveProgress.value?.sessionId === sessionId ? liveProgress.value : null;
  if (!progress) {
    return null;
  }

  const percent = Math.max(8, Math.min(95, Math.round(((progress.analyzedFiles + 0.5) / Math.max(1, progress.totalFiles)) * 100)));
  const label =
    progress.phase === 'synthesizing'
      ? copy.progress.synthesizing
      : copy.diff.reviewingProgress(Math.min(progress.analyzedFiles + 1, progress.totalFiles), progress.totalFiles);

  return (
    <div class="flex h-7 shrink-0 items-center gap-2 rounded-md bg-secondary pl-2.5 pr-1 text-xs">
      <Loader2 size={13} class="animate-spin text-primary" />
      <span>{label}</span>
      <div class="h-1 w-16 overflow-hidden rounded-full bg-border">
        <div class="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${percent}%` }} />
      </div>
      {progress.findingIds.length > 0 && (
        <Badge variant="danger" shape="count">
          {progress.findingIds.length}
        </Badge>
      )}
      <Button variant="ghost" size="xs" onClick={() => void reviewApi.cancelReviewRun(progress.runId)}>
        {copy.thread.stop}
      </Button>
    </div>
  );
}
