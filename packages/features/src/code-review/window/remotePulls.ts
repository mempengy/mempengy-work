import { ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import type { GitLabServerView } from '@mempengy/shared/features/code-review/common/types';
import type { InboxItem } from './openReview';
import { reviewApi } from './state';

export type PullFilter = 'review_requested' | 'authored' | 'open';

const GITLAB_FILTER = { review_requested: 'assigned', authored: 'authored', open: 'open' } as const;

function reportFailure(e: unknown): never[] {
  notice.value = ipcErrorMessage(e);

  return [];
}

export async function fetchGitHubPulls(filter: PullFilter, repo?: string): Promise<InboxItem[]> {
  const items = await reviewApi.listGitHubPrs({ repo: repo || undefined, filter }).catch(reportFailure);

  return (items ?? []).map((item) => ({ ...item, source: 'github' as const }));
}

export async function fetchGitLabPulls(server: GitLabServerView, filter: PullFilter, project?: string): Promise<InboxItem[]> {
  const items = await reviewApi.listGitLabMrs({ serverId: server.id, project: project || undefined, filter: GITLAB_FILTER[filter] }).catch(reportFailure);

  return (items ?? []).map((item) => ({ ...item, source: 'gitlab' as const, serverId: server.id }));
}

/** Everything waiting on the person across every connected account, newest first. */
export async function fetchInbox(filter: PullFilter, isGitHubConnected: boolean, servers: GitLabServerView[]): Promise<InboxItem[]> {
  const lists = await Promise.all([
    isGitHubConnected ? fetchGitHubPulls(filter) : Promise.resolve([]),
    ...servers.filter((server) => server.auth.isConnected).map((server) => fetchGitLabPulls(server, filter))
  ]);

  return lists.flat().sort((first, second) => second.updatedAt - first.updatedAt);
}
