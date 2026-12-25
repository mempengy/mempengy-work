import type { ReviewSource } from '../common/types';
import { copy } from '../copy';

export function remoteLabelOf(source: ReviewSource): string {
  if (source === 'github') {
    return copy.sources.github;
  }

  return source === 'gitlab' ? copy.sources.gitlab : copy.sources.git;
}
