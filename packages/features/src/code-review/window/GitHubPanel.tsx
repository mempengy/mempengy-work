import { GitBranch } from 'lucide-react';
import { useState } from 'react';
import type { CodeReviewConfigView } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { AuthDialogProps } from './AuthDialog';
import { ComboPicker } from './ComboPicker';
import { ConnectCard } from './ConnectCard';
import { FilterBar } from './FilterBar';
import { openReview, targetForItem, type InboxItem } from './openReview';
import { PullList } from './PullList';
import { fetchGitHubPulls, type PullFilter } from './remotePulls';
import { reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

type AuthMode = AuthDialogProps['mode'];

const openItem = (item: InboxItem) => void openReview(targetForItem(item));

export function GitHubPanel({ config, onAuth }: { config: CodeReviewConfigView | null; onAuth: (mode: AuthMode) => void }) {
  const [filter, setFilter] = useState<PullFilter>('review_requested');
  const [searchQuery, setSearchQuery] = useState('');
  const [repo, setRepo] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const isConnected = Boolean(config?.githubAuth.isConnected);
  const repos = useAsyncList(isConnected ? async () => (await reviewApi.listGitHubRepos()) ?? [] : null, [isConnected], 'github-repos');
  const pulls = useAsyncList(isConnected ? () => fetchGitHubPulls(filter, repo) : null, [isConnected, filter, repo, refreshCount], 'github-pulls');

  if (!isConnected) {
    return <ConnectCard title={copy.remote.connectGitHubTitle} body={copy.remote.connectGitHubBody} onSignIn={() => onAuth({ kind: 'github' })} />;
  }

  const groups = [{ items: [{ value: '', label: copy.home.allRepos }, ...repos.items.map((item) => ({ value: item.slug, label: item.label }))] }];

  return (
    <div className="space-y-3">
      <FilterBar
        filter={filter}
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
        emptyText={copy.remote.emptyPrs}
        showSource={false}
        searchQuery={searchQuery}
        onOpen={openItem}
      />
      <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span>{copy.home.connectedAs(config?.githubAuth.account ?? '')}</span>
        <button
          type="button"
          className="rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => onAuth({ kind: 'github' })}
        >
          {copy.home.manageAccount}
        </button>
      </div>
    </div>
  );
}
