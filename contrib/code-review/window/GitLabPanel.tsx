import { GitBranch, Plus } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { Button } from '@/components/ui/button';
import type { CodeReviewConfigView, GitLabServerView, RemoteRepoItem } from '../common/types';
import { copy } from '../copy';
import type { AuthDialogProps } from './AuthDialog';
import { ComboPicker } from './ComboPicker';
import { ConnectCard } from './ConnectCard';
import { FilterBar } from './FilterBar';
import { openReview, targetForItem, type InboxItem } from './openReview';
import { PullList } from './PullList';
import { fetchGitLabPulls, type PullFilter } from './remotePulls';
import { reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

type AuthMode = AuthDialogProps['mode'];

const openItem = (item: InboxItem) => void openReview(targetForItem(item));

function serverGroups(servers: GitLabServerView[]) {
  return [{ items: servers.map((server) => ({ value: server.id, label: server.label })) }];
}

function GitLabList({
  filter,
  onFilter,
  project,
  onProject,
  projects,
  pulls,
  isLoading,
  onRefresh
}: {
  filter: PullFilter;
  onFilter: (filter: PullFilter) => void;
  project: string;
  onProject: (project: string) => void;
  projects: RemoteRepoItem[];
  pulls: InboxItem[];
  isLoading: boolean;
  onRefresh: () => void;
}) {
  const groups = [{ items: [{ value: '', label: copy.home.allProjects }, ...projects.map((item) => ({ value: item.slug, label: item.label }))] }];

  return (
    <>
      <FilterBar filter={filter} onFilter={onFilter} onRefresh={onRefresh}>
        <ComboPicker
          class="w-56"
          icon={<GitBranch size={14} />}
          value={project}
          selectedLabel={project || copy.home.allProjects}
          groups={groups}
          searchPlaceholder={copy.home.findProject}
          emptyText={copy.home.noMatch}
          onSelect={onProject}
          isMono
        />
      </FilterBar>
      <PullList items={pulls} isLoading={isLoading} emptyText={copy.remote.emptyMrs} showSource={false} onOpen={openItem} />
    </>
  );
}

function GitLabServerBar({
  servers,
  server,
  onServer,
  onAuth
}: {
  servers: GitLabServerView[];
  server: GitLabServerView | undefined;
  onServer: (serverId: string) => void;
  onAuth: (mode: AuthMode) => void;
}) {
  return (
    <div class="flex flex-wrap items-center gap-2">
      <ComboPicker
        class="w-48"
        value={server?.id ?? ''}
        selectedLabel={server?.label ?? copy.sources.gitlab}
        groups={serverGroups(servers)}
        searchPlaceholder={copy.home.findServer}
        emptyText={copy.home.noMatch}
        onSelect={onServer}
      />
      <span class="flex-1" />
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
  const [project, setProject] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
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
    <div class="space-y-3">
      <GitLabServerBar
        servers={servers}
        server={server}
        onServer={(next) => {
          setServerId(next);
          setProject('');
        }}
        onAuth={onAuth}
      />
      {isConnected ? (
        <GitLabList
          filter={filter}
          onFilter={setFilter}
          project={project}
          onProject={setProject}
          projects={projects.items}
          pulls={pulls.items}
          isLoading={pulls.isLoading}
          onRefresh={() => setRefreshCount((count) => count + 1)}
        />
      ) : (
        <ConnectCard
          title={server?.label ?? copy.sources.gitlab}
          body={copy.remote.connectGitLabBody}
          onSignIn={() => onAuth({ kind: 'gitlab', serverId: server?.id })}
        />
      )}
    </div>
  );
}
