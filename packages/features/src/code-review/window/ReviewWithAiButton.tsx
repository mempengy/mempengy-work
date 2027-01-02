import { cn, Mark } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { liveProgress } from './state';

export function ReviewWithAiButton({ hasRun = false, onClick }: { hasRun?: boolean; onClick: () => void }) {
  return (
    <Button
      size="sm"
      variant={hasRun ? 'outline' : 'default'}
      disabled={liveProgress.value !== null}
      onClick={onClick}
      className={cn('group/mark gap-1.5', hasRun && 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/18 hover:text-primary')}
    >
      <Mark size={14} blink={false} />
      {copy.diff.reviewWithAi}
    </Button>
  );
}
