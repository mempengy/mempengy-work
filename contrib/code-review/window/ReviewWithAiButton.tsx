import { Sparkles } from 'lucide-preact';
import { Button } from '@/components/ui/button';
import { copy } from '../copy';
import { liveProgress } from './state';

export function ReviewWithAiButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" disabled={liveProgress.value !== null} onClick={onClick}>
      <Sparkles size={13} />
      {copy.diff.reviewWithAi}
    </Button>
  );
}
