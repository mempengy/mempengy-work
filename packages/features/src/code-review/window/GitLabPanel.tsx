import { GitBranch, Plus, Settings2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@mempengy/ui/components/ui/button';
import type { CodeReviewConfigView, GitLabServerView, RemoteRepoItem } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import type { AuthDialogProps } from './AuthDialog';
import { ComboPicker } from './ComboPicker';
import { ConnectCard } from './ConnectCard';
import { FilterBar } from './FilterBar';
import { GitLabServersDialog } from './GitLabServersDialog';
import { openReview, targetForItem, type InboxItem } from './openReview';
import { PullList } from './PullList';
import { fetchGitLabPulls, type PullFilter } from './remotePulls';
import { reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

type AuthMode = AuthDialogProps['mode'];

const openItem = (item: InboxItem) => void openReview(targetForItem(item));

function serverGroups(servers: GitLabServerView[]) {
  return [
    {
      items: servers.map((server) => ({
        value: server.id,
        label: server.label,
        hint: server.auth.isConnected ? server.auth.account : copy.remote.notConnected
      }))
    }
  ];
}

function GitLabList({
  filter,
  onFilter,
  searchQuery,
  onSearchQuery,
  project,
  onProject,
  projects,
  pulls,
  isLoading,
  onRefresh,
  account,
  onManageAccount
}: {
  filter: PullFilter;
  onFilter: (filter: PullFilter) => void;
  searchQuery: string;
  onSearchQuery: (query: string) => void;
  project: string;
  onProject: (project: string) => void;
  projects: RemoteRepoItem[];
  pulls: InboxItem[];
  isLoading: boolean;
  onRefresh: () => void;
  account: string;
  onManageAccount: () => void;
}) {
  const groups = [{ items: [{ value: '', label: copy.home.allProjects }, ...projects.map((item) => ({ value: item.slug, label: item.label }))] }];

  return (
    <>
      <FilterBar filter={filter} onFilter={onFilter} onRefresh={onRefresh} searchQuery={searchQuery} onSearchQuery={onSearchQuery}>
        <ComboPicker
          className="w-56"
          icon={<GitBranch size={14} />}
          value={project}
          selectedLabel={project || copy.home.allProjects}
          groups={groups}
          searchPlaceholder={copy.home.findProject}
          emptyText={copy.home.noMatch}
          onSelect={onProject}
        />
      </FilterBar>
      <PullList items={pulls} isLoading={isLoading} emptyText={copy.remote.emptyMrs} showSource={false} searchQuery={searchQuery} onOpen={openItem} />
      <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span>{copy.home.connectedAs(account)}</span>
        <button
          type="button"
          className="rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
          onClick={onManageAccount}
        >
          {copy.home.manageAccount}
        </button>
      </div>
    </>
  );
}

function GitLabServerBar({
  servers,
  server,
  onServer,
  onAuth,
  onManageServers
}: {
  servers: GitLabServerView[];
  server: GitLabServerView | undefined;
  onServer: (serverId: string) => void;
  onAuth: (mode: AuthMode) => void;
  onManageServers: () => void;
}) {
  const pickerFooter = (
    <div className="border-t p-1">
      <button
        type="button"
        onClick={onManageServers}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Settings2 size={12} />
        {copy.remote.manageServers}
      </button>
    </div>
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ComboPicker
        className="w-52"
        value={server?.id ?? ''}
        selectedLabel={server?.label ?? copy.sources.gitlab}
        groups={serverGroups(servers)}
        searchPlaceholder={copy.home.findServer}
        emptyText={copy.home.noMatch}
        onSelect={onServer}
        footer={pickerFooter}
      />
      <span className="flex-1" />
      <Button variant="ghost" size="sm" onClick={onManageServers}>
        <Settings2 size={13} />
        {copy.remote.manageServers}
      </Button>
      <Button variant="outline" size="sm" onClick={() => onAuth({ kind: 'gitlab', isAddingServer: true })}>
        <Plus size={12} />
        {copy.remote.addServer}
      </Button>
    </div>
  );
}

export function GitLabPanel({ config, onAuth }: { config: CodeReviewConfigView | null; onAuth: (mode: AuthMode) => void }) {
  const servers = config?.gitlabServers ?? [];
  const [serverId, setServerId] = useState(servers[0]?.id ?? 'gitlab.com');
  const [filter, setFilter] = useState<PullFilter>('review_requested');
  const [searchQuery, setSearchQuery] = useState('');
  const [project, setProject] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const [isManageOpen, setIsManageOpen] = useState(false);

  // Fall back to gitlab.com if the currently selected server was deleted.
  useEffect(() => {
    if (servers.length > 0 && !servers.some((candidate) => candidate.id === serverId)) {
      setServerId(servers[0].id);
      setProject('');
    }
  }, [servers, serverId]);

  const server = servers.find((candidate) => candidate.id === serverId) ?? servers[0];
  const connectedServer = server?.auth.isConnected ? server : undefined;
  const isConnected = connectedServer !== undefined;
  const projects = useAsyncList(
    connectedServer ? async () => (await reviewApi.listGitLabProjects(connectedServer.id)) ?? [] : null,
    [server?.id, isConnected],
    'gitlab-projects'
  );
  const pulls = useAsyncList(
    connectedServer ? () => fetchGitLabPulls(connectedServer, filter, project) : null,
    [server?.id, isConnected, filter, project, refreshCount],
    'gitlab-pulls'
  );

  return (
    <div className="space-y-3">
      <GitLabServerBar
        servers={servers}
        server={server}
        onServer={(next) => {
          setServerId(next);
          setProject('');
        }}
        onAuth={onAuth}
        onManageServers={() => setIsManageOpen(true)}
      />
      {isConnected ? (
        <GitLabList
          filter={filter}
          onFilter={setFilter}
          searchQuery={searchQuery}
          onSearchQuery={setSearchQuery}
          project={project}
          onProject={setProject}
          projects={projects.items}
          pulls={pulls.items}
          isLoading={pulls.isLoading}
          onRefresh={() => setRefreshCount((count) => count + 1)}
          account={connectedServer.auth.account ?? ''}
          onManageAccount={() => onAuth({ kind: 'gitlab', serverId: connectedServer.id })}
        />
      ) : (
        <ConnectCard
          title={server?.label ?? copy.sources.gitlab}
          body={copy.remote.connectGitLabBody}
          onSignIn={() => onAuth({ kind: 'gitlab', serverId: server?.id })}
        />
      )}
      <GitLabServersDialog
        open={isManageOpen}
        servers={servers}
        onClose={() => setIsManageOpen(false)}
        onAuth={onAuth}
        onRemoved={(removedId) => {
          if (removedId === serverId) {
            setServerId('gitlab.com');
            setProject('');
          }
        }}
      />
    </div>
  );
}
