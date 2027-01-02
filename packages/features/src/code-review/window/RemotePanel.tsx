import { GitBranch } from 'lucide-react';
import { useEffect, useState } from 'react';
import { gitProviderView } from '@mempengy/feature-api/renderer';
import type { ReviewServerView } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { AuthDialogProps } from './AuthDialog';
import { ComboPicker } from './ComboPicker';
import { ConnectCard } from './ConnectCard';
import { FilterBar } from './FilterBar';
import { openReview, targetForItem, type InboxItem } from './openReview';
import { PullList } from './PullList';
import { fetchServerPulls } from './remotePulls';
import { reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

type AuthMode = AuthDialogProps['mode'];

const openItem = (item: InboxItem) => void openReview(targetForItem(item));

/** Change requests on one review-capable git server, driven entirely by its provider view and filters. */
export function RemotePanel({ entry, onAuth }: { entry: ReviewServerView; onAuth: (mode: AuthMode) => void }) {
  const { server, filters, account, isConnected } = entry;
  const view = gitProviderView(server.providerId);
  const defaultFilter = filters.find((candidate) => candidate.isDefault)?.id ?? filters[0]?.id ?? 'open';
  const [filter, setFilter] = useState<string>(defaultFilter);
  const [searchQuery, setSearchQuery] = useState('');
  const [repo, setRepo] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    setFilter(defaultFilter);
    setRepo('');
    setSearchQuery('');
  }, [server.id, defaultFilter]);

  const repos = useAsyncList(
    isConnected ? async () => (await reviewApi.listRepos(server.id)) ?? [] : null,
    [server.id, isConnected],
    `remote-repos:${server.id}`
  );
  const pulls = useAsyncList(
    isConnected ? () => fetchServerPulls(entry, filter, repo) : null,
    [server.id, isConnected, filter, repo, refreshCount],
    `remote-pulls:${server.id}`
  );

  const manyNoun = view?.changeRequest?.many ?? 'change requests';
  if (!isConnected) {
    return (
      <ConnectCard
        title={copy.remote.connectTitle(server.label)}
        body={copy.remote.connectBody(server.label, manyNoun)}
        onSignIn={() => onAuth({ serverId: server.id })}
      />
    );
  }

  const filterOptions = filters.map((candidate) => ({
    value: candidate.id,
    label: view?.filterLabels?.[candidate.id] ?? candidate.id
  }));
  const groups = [{ items: [{ value: '', label: copy.home.allRepos }, ...repos.items.map((item) => ({ value: item.slug, label: item.label }))] }];
  const accountLabel = account?.identity || account?.label || server.host;

  return (
    <div className="space-y-3">
      <FilterBar
        filter={filter}
        options={filterOptions}
        onFilter={setFilter}
        onRefresh={() => setRefreshCount((count) => count + 1)}
        searchQuery={searchQuery}
        onSearchQuery={setSearchQuery}
      >
        <ComboPicker
          className="w-56"
          icon={<GitBranch size={14} />}
          value={repo}
          selectedLabel={repo || copy.home.allRepos}
          groups={groups}
          searchPlaceholder={copy.home.searchRepos}
          emptyText={copy.home.noMatch}
          onSelect={setRepo}
        />
      </FilterBar>
      <PullList
        items={pulls.items}
        isLoading={pulls.isLoading}
        emptyText={copy.remote.emptyChangeRequests(manyNoun)}
        showSource={false}
        searchQuery={searchQuery}
        onOpen={openItem}
      />
      <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span>{copy.home.connectedAs(accountLabel)}</span>
        <button
          type="button"
          className="rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => onAuth({ serverId: server.id })}
        >
          {copy.home.manageAccount}
        </button>
      </div>
    </div>
  );
}
