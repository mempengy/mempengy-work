import { useState } from 'react';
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

/** Everything waiting on you across every connected review-capable git server. */
export function InboxPanel({ config, onAuth }: { config: CodeReviewConfigView | null; onAuth: (mode: AuthMode) => void }) {
  const [filter, setFilter] = useState<PullFilter>('review_requested');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const connected = (config?.servers ?? []).filter((entry) => entry.isConnected);
  const hasAccount = connected.length > 0;
  const { items, isLoading } = useAsyncList(
    hasAccount ? () => fetchInbox(filter, connected) : null,
    [filter, connected.map((entry) => entry.server.id).join(','), refreshCount],
    'inbox'
  );

  if (!hasAccount) {
    return <ConnectCard title={copy.home.tabs.inbox} body={copy.home.connectToSee} onSignIn={() => onAuth({})} />;
  }

  return (
    <div className="space-y-3">
      <FilterBar
        filter={filter}
        onFilter={(next) => setFilter(next as PullFilter)}
        onRefresh={() => setRefreshCount((count) => count + 1)}
        searchQuery={searchQuery}
        onSearchQuery={setSearchQuery}
      />
      <PullList items={items} isLoading={isLoading} emptyText={copy.home.inboxEmpty} showSource searchQuery={searchQuery} onOpen={openItem} />
    </div>
  );
}
