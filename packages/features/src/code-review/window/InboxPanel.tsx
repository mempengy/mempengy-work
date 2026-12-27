import { useState } from 'preact/hooks';
import type { CodeReviewConfigView } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { AuthDialogProps } from './AuthDialog';
import { ConnectCard } from './ConnectCard';
import { FilterBar } from './FilterBar';
import { openReview, targetForItem, type InboxItem } from './openReview';
import { PullList } from './PullList';
import { fetchInbox, type PullFilter } from './remotePulls';
import { useAsyncList } from './useAsyncList';

type AuthMode = AuthDialogProps['mode'];

const openItem = (item: InboxItem) => void openReview(targetForItem(item));

/** Everything waiting on you across every connected account. */
export function InboxPanel({ config, onAuth }: { config: CodeReviewConfigView | null; onAuth: (mode: AuthMode) => void }) {
  const [filter, setFilter] = useState<PullFilter>('review_requested');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const servers = (config?.gitlabServers ?? []).filter((server) => server.auth.isConnected);
  const isGitHubConnected = Boolean(config?.githubAuth.isConnected);
  const hasAccount = isGitHubConnected || servers.length > 0;
  const { items, isLoading } = useAsyncList(
    hasAccount ? () => fetchInbox(filter, isGitHubConnected, servers) : null,
    [filter, isGitHubConnected, servers.map((server) => server.id).join(','), refreshCount],
    'inbox'
  );

  if (!hasAccount) {
    return <ConnectCard title={copy.home.tabs.inbox} body={copy.home.connectToSee} onSignIn={() => onAuth({ kind: 'github' })} />;
  }

  return (
    <div class="space-y-3">
      <FilterBar
        filter={filter}
        onFilter={setFilter}
        onRefresh={() => setRefreshCount((count) => count + 1)}
        searchQuery={searchQuery}
        onSearchQuery={setSearchQuery}
      />
      <PullList items={items} isLoading={isLoading} emptyText={copy.home.inboxEmpty} showSource searchQuery={searchQuery} onOpen={openItem} />
    </div>
  );
}
