import type { ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { activeReview, reviewConfig } from './state';

export function remoteLabelOf(source: ReviewSource, serverId?: string | null): string {
  if (source === 'git') {
    return copy.sources.git;
  }

  const targetId = serverId ?? activeReview.value?.session.hostId;
  const server = targetId ? reviewConfig.value?.servers.find((entry) => entry.server.id === targetId)?.server : undefined;

  return server?.label ?? copy.sources.remote;
}
