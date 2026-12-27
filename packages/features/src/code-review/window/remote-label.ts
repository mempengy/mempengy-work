import type { ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';

export function remoteLabelOf(source: ReviewSource): string {
  if (source === 'github') {
    return copy.sources.github;
  }

  return source === 'gitlab' ? copy.sources.gitlab : copy.sources.git;
}
