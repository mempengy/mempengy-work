import { ArrowLeftRight, FolderOpen, GitPullRequest, Link2, Loader2, Plus } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { activeProject, cn, ipcErrorMessage, notice, pickProjectFolder, workspaceTree } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import type { GitRefsResult, RemotePullItem, RemoteRepoItem, ReviewSessionSummary, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { AuthDialog, type AuthDialogProps } from './AuthDialog';
import { activeReview, reviewApi, reviewConfig, reviewLoading, reviewSourceTab } from './state';

const WORKING_TREE_REF = '__WORKING_TREE__';

export function ReviewHome() {
  const config = reviewConfig.value;
  const source = reviewSourceTab.value;
  const [urlInput, setUrlInput] = useState('');
  const [authDialog, setAuthDialog] = useState<AuthDialogProps['mode']>(null);

  // Local Git state (folder belongs strictly inside Local Git)
  const codeFolders = useMemo(() => {
    const folders = new Set<string>();
    const current = activeProject()?.folderPath;
    if (current) {
      folders.add(current);
    }

    for (const project of workspaceTree.value.projects) {
      if (project.folderPath) {
        folders.add(project.folderPath);
      }
    }

    return [...folders];
  }, []);

  const [selectedFolder, setSelectedFolder] = useState<string>(codeFolders[0] ?? '');
  const [gitRefs, setGitRefs] = useState<GitRefsResult | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [baseRef, setBaseRef] = useState('main');
  const [headRef, setHeadRef] = useState('HEAD');
  const [recentSessions, setRecentSessions] = useState<ReviewSessionSummary[]>([]);

  // GitHub state
  const [ghRepos, setGhRepos] = useState<RemoteRepoItem[]>([]);
  const [ghRepo, setGhRepo] = useState('');
  const [ghFilter, setGhFilter] = useState<'review_requested' | 'authored' | 'open'>('review_requested');
  const [ghPrs, setGhPrs] = useState<RemotePullItem[]>([]);
  const [isGhLoading, setIsGhLoading] = useState(false);

  // GitLab state
  const [glServerId, setGlServerId] = useState(config?.gitlabServers[0]?.id ?? 'gitlab.com');
  const [glProjects, setGlProjects] = useState<RemoteRepoItem[]>([]);
  const [glProject, setGlProject] = useState('');
  const [glFilter, setGlFilter] = useState<'assigned' | 'authored' | 'open'>('assigned');
  const [glMrs, setGlMrs] = useState<RemotePullItem[]>([]);
  const [isGlLoading, setIsGlLoading] = useState(false);

  useEffect(() => {
    void reviewApi.listRecentSessions('git').then((list) => setRecentSessions(list ?? []));
  }, []);

  useEffect(() => {
    if (!selectedFolder) {
      setGitRefs(null);

      return;
    }

    let cancelled = false;
    setGitError(null);
    void reviewApi
      .listGitRefs(selectedFolder)
      .then((refs) => {
        if (cancelled) {
          return;
        }

        setGitRefs(refs);
        const defaultBase = refs.branches.includes('main') ? 'main' : refs.branches.includes('master') ? 'master' : (refs.branches[0] ?? 'HEAD~1');
        const defaultHead = refs.currentBranch && refs.currentBranch !== defaultBase ? refs.currentBranch : refs.hasUncommitted ? WORKING_TREE_REF : 'HEAD';
        setBaseRef(defaultBase);
        setHeadRef(defaultHead);
      })
      .catch((e) => {
        if (!cancelled) {
          setGitRefs(null);
          setGitError(ipcErrorMessage(e));
        }
      });

    void reviewApi
      .detectRemote(selectedFolder)
      .then((detected) => {
        if (cancelled || !detected) {
          return;
        }

        if (detected.source === 'github' && !ghRepo) {
          setGhRepo(detected.repoSlug);
        } else if (detected.source === 'gitlab') {
          if (detected.serverId) {
            setGlServerId(detected.serverId);
          }

          if (!glProject) {
            setGlProject(detected.repoSlug);
          }
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-deps
  }, [selectedFolder]);

  useEffect(() => {
    if (source !== 'github' || !config?.githubAuth.isConnected) {
      return;
    }

    let cancelled = false;
    setIsGhLoading(true);
    void Promise.all([
      reviewApi.listGitHubRepos().catch(() => []),
      reviewApi.listGitHubPrs({ repo: ghRepo || undefined, filter: ghFilter }).catch((e) => {
        notice.value = ipcErrorMessage(e);

        return [];
      })
    ])
      .then(([repos, prs]) => {
        if (!cancelled) {
          setGhRepos(repos ?? []);
          setGhPrs(prs ?? []);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsGhLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source, config?.githubAuth.isConnected, ghRepo, ghFilter]);

  const activeGlServer = config?.gitlabServers.find((server) => server.id === glServerId) ?? config?.gitlabServers[0];

  useEffect(() => {
    if (source !== 'gitlab' || !activeGlServer?.auth.isConnected) {
      return;
    }

    let cancelled = false;
    setIsGlLoading(true);
    void Promise.all([
      reviewApi.listGitLabProjects(activeGlServer.id).catch(() => []),
      reviewApi.listGitLabMrs({ serverId: activeGlServer.id, project: glProject || undefined, filter: glFilter }).catch((e) => {
        notice.value = ipcErrorMessage(e);

        return [];
      })
    ])
      .then(([projects, mrs]) => {
        if (!cancelled) {
          setGlProjects(projects ?? []);
          setGlMrs(mrs ?? []);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsGlLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [source, activeGlServer?.id, activeGlServer?.auth.isConnected, glProject, glFilter]);

  const openFromUrl = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      return;
    }

    reviewLoading.value = true;
    try {
      activeReview.value = await reviewApi.openUrl({ url: trimmed, localRepoPath: selectedFolder || null });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      reviewLoading.value = false;
    }
  };

  const openLocalDiff = async (repoPath: string, base: string, head: string) => {
    reviewLoading.value = true;
    try {
      activeReview.value = await reviewApi.loadGitDiff({ repoPath, baseRef: base, headRef: head });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      reviewLoading.value = false;
    }
  };

  const openGitHubPr = async (item: RemotePullItem) => {
    const [owner, repo] = item.repoSlug.split('/');
    if (!owner || !repo) {
      return;
    }

    reviewLoading.value = true;
    try {
      activeReview.value = await reviewApi.loadGitHubPr({ owner, repo, number: item.number, localRepoPath: selectedFolder || null });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      reviewLoading.value = false;
    }
  };

  const openGitLabMr = async (item: RemotePullItem) => {
    if (!activeGlServer || !item.repoSlug) {
      return;
    }

    reviewLoading.value = true;
    try {
      activeReview.value = await reviewApi.loadGitLabMr({
        serverId: activeGlServer.id,
        projectPath: item.repoSlug,
        iid: item.number,
        localRepoPath: selectedFolder || null
      });
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      reviewLoading.value = false;
    }
  };

  const pickFolder = async () => {
    const picked = await pickProjectFolder();
    if (picked) {
      setSelectedFolder(picked);
    }
  };

  const allRefs = useMemo(() => {
    if (!gitRefs) {
      return [];
    }

    return [...new Set([...gitRefs.branches, ...gitRefs.tags, 'HEAD', 'HEAD~1'])];
  }, [gitRefs]);

  return (
    <div class="scroll-y min-h-0 flex-1">
      <div class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-8 pb-10">
        {/* Clean Header */}
        <div class="flex items-center gap-3">
          <div class="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <GitPullRequest size={18} />
          </div>
          <div>
            <h1 class="text-lg font-semibold tracking-tight">{copy.title}</h1>
            <p class="mt-0.5 text-[13px] text-muted-foreground">{copy.subtitle}</p>
          </div>
        </div>

        {/* Quick Open URL Bar */}
        <div class="flex items-center gap-2 rounded-xl border bg-card p-2 shadow-card">
          <Link2 size={15} class="ml-2 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={urlInput}
            onInput={(e) => setUrlInput((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === 'Enter' && void openFromUrl()}
            placeholder={copy.urlPlaceholder}
            class="min-w-0 flex-1 bg-transparent px-1 py-1 text-[13px] focus:outline-none"
          />
          <Button size="sm" variant="outline" disabled={!urlInput.trim() || reviewLoading.value} onClick={() => void openFromUrl()}>
            {reviewLoading.value ? <Loader2 size={13} class="animate-spin" /> : copy.open}
          </Button>
        </div>

        {/* Source Tabs First */}
        <div class="border-b">
          <div class="inline-flex gap-1 text-[13px]" role="tablist">
            {(['git', 'github', 'gitlab'] as ReviewSource[]).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={source === tab}
                onClick={() => (reviewSourceTab.value = tab)}
                class={cn(
                  'border-b-2 px-3.5 py-2 font-medium transition-colors',
                  source === tab ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                {copy.sources[tab]}
              </button>
            ))}
          </div>
        </div>

        {/* LOCAL GIT */}
        {source === 'git' && (
          <div class="space-y-4">
            <div class="space-y-4 rounded-xl border bg-card p-5 shadow-card">
              <div class="space-y-1.5">
                <label class="block text-xs font-medium text-muted-foreground">{copy.git.folder}</label>
                <div class="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedFolder}
                    onChange={(e) => setSelectedFolder((e.target as HTMLSelectElement).value)}
                    class="h-9 min-w-[220px] flex-1 rounded-lg border bg-background px-3 font-mono text-xs"
                  >
                    {!selectedFolder && <option value="">{copy.git.noFolder}</option>}
                    {[...new Set(selectedFolder ? [selectedFolder, ...codeFolders] : codeFolders)].map((folder) => (
                      <option key={folder} value={folder}>
                        {folder}
                      </option>
                    ))}
                  </select>
                  <Button variant="outline" size="sm" onClick={() => void pickFolder()}>
                    <FolderOpen size={13} />
                    {copy.git.browse}
                  </Button>
                </div>
              </div>

              {gitError && <div class="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">{gitError}</div>}

              {gitRefs && (
                <>
                  <div class="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
                    <div class="space-y-1">
                      <label class="block text-xs font-medium text-muted-foreground">{copy.git.base}</label>
                      <select
                        value={baseRef}
                        onChange={(e) => setBaseRef((e.target as HTMLSelectElement).value)}
                        class="h-9 w-full rounded-lg border bg-background px-3 font-mono text-xs"
                      >
                        {allRefs.map((ref) => (
                          <option key={ref} value={ref}>
                            {ref}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button
                      variant="outline"
                      size="icon"
                      title={copy.git.swap}
                      onClick={() => {
                        if (headRef !== WORKING_TREE_REF) {
                          const prevBase = baseRef;
                          setBaseRef(headRef);
                          setHeadRef(prevBase);
                        }
                      }}
                    >
                      <ArrowLeftRight size={13} />
                    </Button>
                    <div class="space-y-1">
                      <label class="block text-xs font-medium text-muted-foreground">{copy.git.compare}</label>
                      <select
                        value={headRef}
                        onChange={(e) => setHeadRef((e.target as HTMLSelectElement).value)}
                        class="h-9 w-full rounded-lg border bg-background px-3 font-mono text-xs"
                      >
                        <option value={WORKING_TREE_REF}>{copy.git.uncommitted}</option>
                        {allRefs.map((ref) => (
                          <option key={ref} value={ref}>
                            {ref}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                    <div class="flex flex-wrap items-center gap-1.5 text-xs">
                      <span class="mr-1 text-muted-foreground">{copy.git.quick}</span>
                      <Button variant="outline" size="sm" onClick={() => void openLocalDiff(selectedFolder, baseRef, 'HEAD')}>
                        {`${baseRef}…HEAD`}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => void openLocalDiff(selectedFolder, 'HEAD', WORKING_TREE_REF)}>
                        {copy.git.uncommitted}
                      </Button>
                    </div>
                    <Button size="sm" disabled={reviewLoading.value} onClick={() => void openLocalDiff(selectedFolder, baseRef, headRef)}>
                      {copy.git.compareButton}
                    </Button>
                  </div>
                </>
              )}
            </div>

            {recentSessions.length > 0 && (
              <div class="rounded-xl border bg-card p-4 shadow-card">
                <div class="mb-2 text-xs font-medium text-muted-foreground">{copy.git.recent}</div>
                <div class="divide-y">
                  {recentSessions.map((session) => (
                    <button
                      key={session.id}
                      type="button"
                      onClick={() => session.repoPath && void openLocalDiff(session.repoPath, session.baseRef, session.headRef)}
                      class="-mx-2 flex w-full items-center justify-between rounded px-2 py-2.5 text-left transition-colors hover:bg-accent/50"
                    >
                      <div class="min-w-0">
                        <div class="truncate font-mono text-xs font-medium">{session.title}</div>
                        <div class="truncate text-xs text-muted-foreground">{session.repoPath}</div>
                      </div>
                      <span class="shrink-0 text-xs text-muted-foreground">{copy.git.resume}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* GITHUB */}
        {source === 'github' && (
          <div class="space-y-3">
            {!config?.githubAuth.isConnected ? (
              <div class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-10 text-center">
                <div class="text-sm font-semibold">{copy.remote.connectGitHubTitle}</div>
                <p class="max-w-md text-xs text-muted-foreground">{copy.remote.connectGitHubBody}</p>
                <Button size="sm" onClick={() => setAuthDialog({ kind: 'github' })}>
                  {copy.remote.signIn}
                </Button>
              </div>
            ) : (
              <>
                <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border bg-card p-3 text-xs">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-muted-foreground">{copy.remote.repository}</span>
                    <select
                      value={ghRepo}
                      onChange={(e) => setGhRepo((e.target as HTMLSelectElement).value)}
                      class="h-8 rounded-md border bg-background px-2.5 font-mono text-xs"
                    >
                      <option value="">{copy.remote.allRepos}</option>
                      {ghRepos.map((repo) => (
                        <option key={repo.slug} value={repo.slug}>
                          {repo.label}
                        </option>
                      ))}
                    </select>
                    <div class="inline-flex rounded-md bg-secondary p-0.5">
                      {(
                        [
                          ['review_requested', copy.remote.filters.reviewRequested],
                          ['authored', copy.remote.filters.authored],
                          ['open', copy.remote.filters.open]
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setGhFilter(value)}
                          class={cn('rounded px-2 py-1 text-xs', ghFilter === value ? 'bg-background font-medium shadow-card' : 'text-muted-foreground')}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div class="flex items-center gap-2 text-muted-foreground">
                    <span class="size-2 rounded-full bg-success" />
                    <span class="font-mono">{config.githubAuth.account}</span>
                    <Button variant="outline" size="sm" onClick={() => setAuthDialog({ kind: 'github' })}>
                      {copy.remote.account}
                    </Button>
                  </div>
                </div>

                <RemotePullList items={ghPrs} isLoading={isGhLoading} emptyText={copy.remote.emptyPrs} prefix="#" onOpen={(item) => void openGitHubPr(item)} />
              </>
            )}
          </div>
        )}

        {/* GITLAB */}
        {source === 'gitlab' && (
          <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border bg-card p-3 text-xs">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-muted-foreground">{copy.remote.server}</span>
                <select
                  value={activeGlServer?.id ?? 'gitlab.com'}
                  onChange={(e) => {
                    setGlServerId((e.target as HTMLSelectElement).value);
                    setGlProject('');
                  }}
                  class="h-8 rounded-md border bg-background px-2.5 font-mono text-xs"
                >
                  {(config?.gitlabServers ?? []).map((server) => (
                    <option key={server.id} value={server.id}>
                      {server.label}
                    </option>
                  ))}
                </select>
                {activeGlServer?.auth.isConnected && (
                  <>
                    <span class="text-muted-foreground">{copy.remote.project}</span>
                    <select
                      value={glProject}
                      onChange={(e) => setGlProject((e.target as HTMLSelectElement).value)}
                      class="h-8 rounded-md border bg-background px-2.5 font-mono text-xs"
                    >
                      <option value="">{copy.remote.allProjects}</option>
                      {glProjects.map((project) => (
                        <option key={project.slug} value={project.slug}>
                          {project.label}
                        </option>
                      ))}
                    </select>
                    <div class="inline-flex rounded-md bg-secondary p-0.5">
                      {(
                        [
                          ['assigned', copy.remote.filters.assigned],
                          ['authored', copy.remote.filters.authored],
                          ['open', copy.remote.filters.open]
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setGlFilter(value)}
                          class={cn('rounded px-2 py-1 text-xs', glFilter === value ? 'bg-background font-medium shadow-card' : 'text-muted-foreground')}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div class="flex items-center gap-2">
                {activeGlServer?.auth.isConnected && (
                  <Button variant="outline" size="sm" onClick={() => setAuthDialog({ kind: 'gitlab', serverId: activeGlServer.id })}>
                    {activeGlServer.auth.account ?? copy.remote.account}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => setAuthDialog({ kind: 'gitlab', isAddingServer: true })}>
                  <Plus size={12} />
                  {copy.remote.addServer}
                </Button>
              </div>
            </div>

            {!activeGlServer?.auth.isConnected ? (
              <div class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-10 text-center">
                <div class="text-sm font-semibold">{activeGlServer?.label ?? copy.sources.gitlab}</div>
                <p class="max-w-md text-xs text-muted-foreground">{copy.remote.connectGitLabBody}</p>
                <Button size="sm" onClick={() => setAuthDialog({ kind: 'gitlab', serverId: activeGlServer?.id })}>
                  {copy.remote.signIn}
                </Button>
              </div>
            ) : (
              <RemotePullList items={glMrs} isLoading={isGlLoading} emptyText={copy.remote.emptyMrs} prefix="!" onOpen={(item) => void openGitLabMr(item)} />
            )}
          </div>
        )}
      </div>

      <AuthDialog mode={authDialog} onClose={() => setAuthDialog(null)} />
    </div>
  );
}

function RemotePullList({
  items,
  isLoading,
  emptyText,
  prefix,
  onOpen
}: {
  items: RemotePullItem[];
  isLoading: boolean;
  emptyText: string;
  prefix: '#' | '!';
  onOpen: (item: RemotePullItem) => void;
}) {
  if (isLoading) {
    return (
      <div class="grid place-items-center rounded-xl border bg-card py-10 text-xs text-muted-foreground">
        <Loader2 size={16} class="animate-spin" />
      </div>
    );
  }

  if (items.length === 0) {
    return <div class="rounded-xl border border-dashed bg-card py-10 text-center text-xs text-muted-foreground">{emptyText}</div>;
  }

  return (
    <div class="divide-y rounded-xl border bg-card shadow-card">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onOpen(item)}
          class="flex w-full items-center justify-between gap-4 p-4 text-left transition-colors hover:bg-accent/40"
        >
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-2">
              <span class="truncate text-sm font-semibold">{item.title}</span>
              <span class="shrink-0 font-mono text-xs text-muted-foreground">{`${prefix}${item.number}`}</span>
            </div>
            <div class="truncate text-xs text-muted-foreground">
              {item.repoSlug}
              {item.headRef ? ` · ${item.baseRef} ← ${item.headRef}` : ''} · @{item.author}
            </div>
          </div>
          <span class="shrink-0 rounded-lg border bg-background px-3 py-1.5 text-xs font-medium">{copy.open}</span>
        </button>
      ))}
    </div>
  );
}
