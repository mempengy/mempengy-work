import { ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import type { ReviewServerView } from '@mempengy/shared/features/code-review/common/types';
import type { InboxItem } from './openReview';
import { reviewApi } from './state';

export type PullFilter = 'review_requested' | 'authored' | 'open';

function reportFailure(e: unknown): never[] {
  notice.value = ipcErrorMessage(e);

  return [];
}

/** Picks the server's filter id matching a merged-inbox filter (`review_requested` -> server's default filter). */
function resolveServerFilter(entry: ReviewServerView, filter: PullFilter): string {
  if (entry.filters.some((candidate) => candidate.id === filter)) {
    return filter;
  }

  if (filter === 'review_requested') {
    return entry.filters.find((candidate) => candidate.isDefault)?.id ?? entry.filters[0]?.id ?? filter;
  }

  return entry.filters[0]?.id ?? filter;
}

export async function fetchServerPulls(entry: ReviewServerView, filter: string, repo?: string): Promise<InboxItem[]> {
  const items = await reviewApi.listChangeRequests({ serverId: entry.server.id, repo: repo || undefined, filter }).catch(reportFailure);

  return (items ?? []).map((item) => ({
    ...item,
    serverId: entry.server.id,
    providerId: entry.server.providerId,
    serverLabel: entry.server.label
  }));
}

/** Everything waiting on the person across every connected review-capable server, newest first. */
export async function fetchInbox(filter: PullFilter, servers: readonly ReviewServerView[]): Promise<InboxItem[]> {
  const connected = servers.filter((entry) => entry.isConnected);
  const lists = await Promise.all(connected.map((entry) => fetchServerPulls(entry, resolveServerFilter(entry, filter))));

  return lists.flat().sort((first, second) => second.updatedAt - first.updatedAt);
}
