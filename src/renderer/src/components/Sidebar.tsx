import {
  Briefcase,
  Check,
  ChevronDown,
  ChevronRight,
  Code,
  Folder,
  FolderPlus,
  Download,
  GitFork,
  Layers,
  Loader2,
  Moon,
  MoreHorizontal,
  Pencil,
  Plus,
  Puzzle,
  Search,
  Settings,
  Sun,
  Trash2
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { THREAD_MODES } from '../../../shared/events';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '../../../shared/ipc';
import {
  activeId,
  appPage,
  activeWorkspaceId,
  ago,
  appMode,
  collapsedProjects,
  deleteProject,
  deleteWorkspace,
  moveThread,
  moveThreadWorkspace,
  newThread,
  openPlugins,
  searchOpen,
  removeThread,
  renameThread,
  selectThread,
  setActiveWorkspace,
  setAppMode,
  settingsOpen,
  threads,
  toggleProjectCollapsed,
  workspaceTree
} from '@/state';
import { cn } from '@/lib/utils';
import { states, forkThread } from '@/agent';
import { runningJobs } from '@/jobs';
import { clamp, dragging, effSidebarW, overlayMode, SIDEBAR, sidebarMaxW, sidebarW } from '@/layout';
import { ResizeHandle } from './ui/resize';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Tip } from './ui/tooltip';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu';
import { ProjectDialog, WorkspaceDialog } from './ProjectDialog';
import { ExportDialog, exportTarget } from './ExportDialog';
import { Mark, Peek } from '../../../themes/active-visuals';
import { copy, theme } from '../../../themes/active';

function TaskRow({
  t,
  projects,
  workspaces,
  wsIds,
  depth = 0,
  parentTitle
}: {
  t: ThreadRow;
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  depth?: number;
  parentTitle?: string;
}) {
  const active = t.id === activeId.value && appPage.value === 'chat';
  const st = states.value[t.id]?.status;
  const effWsId = t.workspaceId && wsIds.has(t.workspaceId) ? t.workspaceId : (workspaces[0]?.id ?? null);
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);
  const renameDone = useRef(false);
  useEffect(() => {
    if (!renaming) {
      return;
    }

    renameDone.current = false;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renaming]);
  const commitRename = (value: string) => {
    if (renameDone.current) {
      return;
    }

    renameDone.current = true;
    setRenaming(false);
    void renameThread(t.id, value);
  };

  const cancelRename = () => {
    if (renameDone.current) {
      return;
    }

    renameDone.current = true;
    setRenaming(false);
  };

  if (renaming) {
    return (
      <div class="flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 py-0.5" onClick={(e) => e.stopPropagation()}>
        {t.parentId && (
          <span class="grid size-[13px] shrink-0 place-items-center text-muted-foreground/70">
            <GitFork size={11} />
          </span>
        )}
        <Input
          ref={renameRef}
          class="h-7 px-2 text-[13px]"
          defaultValue={t.title}
          maxLength={120}
          aria-label={copy.sidebar.row.titleLabel}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitRename((e.currentTarget as HTMLInputElement).value);
            }

            if (e.key === 'Escape') {
              e.preventDefault();
              cancelRename();
            }
          }}
          onBlur={(e) => commitRename((e.currentTarget as HTMLInputElement).value)}
        />
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => void selectThread(t.id)}
      class={cn(
        'group relative flex min-h-8 w-full cursor-default items-center gap-2 rounded-md px-2.5 py-1 text-left transition-colors',
        active
          ? 'bg-card font-medium text-foreground shadow-card before:absolute before:inset-y-1.5 before:left-0 before:w-[2.5px] before:rounded-full before:bg-primary dark:bg-accent dark:shadow-none'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
      )}
    >
      {t.parentId && (
        <span
          class="grid size-[13px] shrink-0 place-items-center text-muted-foreground/70"
          title={parentTitle ? copy.sidebar.row.forkedFromTitle(parentTitle) : copy.sidebar.row.forkedTitle}
        >
          <GitFork size={11} />
        </span>
      )}
      <span key={t.title} class="enter-soft min-w-0 flex-1">
        <span class="block truncate text-[13px]">{t.title}</span>
        {t.parentId && depth === 0 && (
          <span class="block truncate text-[11px] text-muted-foreground/70">
            {parentTitle ? copy.sidebar.row.forkedFrom(parentTitle) : copy.sidebar.row.forked}
          </span>
        )}
      </span>
      <div class="relative ml-auto h-5 w-10 shrink-0">
        {st === 'running' ? (
          <span
            class="absolute inset-0 grid place-items-center opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0"
            title={copy.sidebar.row.working}
            aria-label={copy.sidebar.row.working}
          >
            <Loader2 size={13} class="animate-spin text-primary" />
          </span>
        ) : st === 'approval' ? (
          <span
            class="absolute inset-0 grid place-items-center opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0"
            title={copy.sidebar.row.waiting}
            aria-label={copy.sidebar.row.waiting}
          >
            <span class="size-2 animate-pulse rounded-full bg-warning" />
          </span>
        ) : runningJobs(t.id) > 0 ? (
          <span
            class="absolute inset-0 grid place-items-center opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0"
            title={copy.sidebar.row.backgroundTask}
            aria-label={copy.sidebar.row.backgroundTask}
          >
            <span class="size-2 animate-pulse rounded-full bg-primary/60" />
          </span>
        ) : (
          <span class="absolute inset-0 flex items-center justify-end text-[11px] opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0">
            {ago(t.updatedAt)}
          </span>
        )}
        <div
          class="invisible absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 has-[[data-state=open]]:visible has-[[data-state=open]]:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={copy.sidebar.row.actions}>
                <MoreHorizontal size={12} />
              </Button>
            </MenuTrigger>
            <MenuContent class="w-48">
              <MenuLabel>{copy.sidebar.row.moveToProject}</MenuLabel>
              {projects.map((p) => (
                <MenuItem key={p.id} disabled={t.projectId === p.id} onSelect={() => void moveThread(t.id, p.id)}>
                  <Folder size={12} class="text-muted-foreground" />
                  <span class="flex-1 truncate">{p.name}</span>
                  {t.projectId === p.id && <Check size={12} class="text-primary" />}
                </MenuItem>
              ))}
              <MenuItem disabled={t.projectId === null} onSelect={() => void moveThread(t.id, null)}>
                <span class="flex-1 truncate">{copy.sidebar.row.noProject}</span>
                {t.projectId === null && <Check size={12} class="text-primary" />}
              </MenuItem>
              {workspaces.length > 1 && (
                <>
                  <MenuSeparator />
                  <MenuLabel>{copy.sidebar.row.moveToWorkspace}</MenuLabel>
                  {workspaces.map((w) => (
                    <MenuItem key={w.id} disabled={effWsId === w.id} onSelect={() => void moveThreadWorkspace(t.id, w.id)}>
                      <Layers size={12} class="text-muted-foreground" />
                      <span class="flex-1 truncate">{w.name}</span>
                      {effWsId === w.id && <Check size={12} class="text-primary" />}
                    </MenuItem>
                  ))}
                </>
              )}
              <MenuSeparator />
              <MenuItem onSelect={() => setRenaming(true)}>
                <Pencil size={12} />
                {copy.sidebar.row.rename}
              </MenuItem>
              <MenuItem onSelect={() => void forkThread(t.id)}>
                <GitFork size={12} />
                {copy.sidebar.row.fork}
              </MenuItem>
              <MenuItem onSelect={() => (exportTarget.value = t)}>
                <Download size={12} />
                {copy.sidebar.row.export}
              </MenuItem>
              <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => void removeThread(t.id)}>
                <Trash2 size={12} />
                {copy.sidebar.row.delete}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
    </div>
  );
}

const MAX_VISIBLE_PROJECT_CHATS = 5;
const PROJECT_CHATS_BATCH_SIZE = 10;

function collectSubtreeIds(roots: ThreadRow[], children: Map<string, ThreadRow[]>): Set<string> {
  const ids = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (ids.has(cur.id)) {
      continue;
    }

    ids.add(cur.id);
    const kids = children.get(cur.id);
    if (kids) {
      stack.push(...kids);
    }
  }

  return ids;
}

function findRootIndex(roots: ThreadRow[], children: Map<string, ThreadRow[]>, targetId: string): number {
  for (let i = 0; i < roots.length; i++) {
    if (collectSubtreeIds([roots[i]], children).has(targetId)) {
      return i;
    }
  }

  return -1;
}

/** Render a group of threads with forks nested under their parent (when the parent is in the same list). */
function TaskTree({
  list,
  projects,
  workspaces,
  wsIds,
  allThreads,
  limit = MAX_VISIBLE_PROJECT_CHATS
}: {
  list: ThreadRow[];
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  allThreads: ThreadRow[];
  limit?: number;
}) {
  const [visibleLimit, setVisibleLimit] = useState(limit);
  const { byId, children, roots } = useMemo(() => {
    const inList = new Set(list.map((t) => t.id));
    const byId = new Map(allThreads.map((t) => [t.id, t]));
    const children = new Map<string, ThreadRow[]>();
    const roots: ThreadRow[] = [];

    for (const t of list) {
      if (t.parentId && inList.has(t.parentId)) {
        const arr = children.get(t.parentId) ?? [];
        arr.push(t);
        children.set(t.parentId, arr);
      } else {
        roots.push(t);
      }
    }

    return { byId, children, roots };
  }, [list, allThreads]);

  const treeRef = useRef({ roots, children });
  treeRef.current = { roots, children };
  const curActiveId = activeId.value;
  useEffect(() => {
    if (!curActiveId) {
      return;
    }

    const idx = findRootIndex(treeRef.current.roots, treeRef.current.children, curActiveId);
    if (idx >= 0) {
      setVisibleLimit((v) => (idx >= v ? idx + 1 : v));
    }
  }, [curActiveId]);

  const visibleRoots = roots.slice(0, visibleLimit);
  const remainingRoots = roots.slice(visibleLimit);
  const hasMore = remainingRoots.length > 0;
  const isExpanded = visibleLimit > limit && roots.length > limit;
  const nextBatchCount = hasMore ? collectSubtreeIds(remainingRoots.slice(0, PROJECT_CHATS_BATCH_SIZE), children).size : 0;

  const renderNode = (t: ThreadRow, depth: number, visited: Set<string>): preact.JSX.Element => {
    if (visited.has(t.id)) {
      return <></>;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(t.id);
    const kids = children.get(t.id) ?? [];
    const parentTitle = t.parentId ? byId.get(t.parentId)?.title : undefined;

    return (
      <div key={t.id} class="space-y-0.5">
        <TaskRow t={t} projects={projects} workspaces={workspaces} wsIds={wsIds} depth={depth} parentTitle={parentTitle} />
        {kids.length > 0 && <div class="ml-3 space-y-0.5 border-l border-border/70 pl-2.5">{kids.map((k) => renderNode(k, depth + 1, nextVisited))}</div>}
      </div>
    );
  };

  return (
    <>
      {visibleRoots.map((r) => renderNode(r, 0, new Set()))}
      {(hasMore || isExpanded) && (
        <div class="flex min-h-7 w-full items-center gap-1">
          {hasMore && (
            <button
              type="button"
              onClick={() => setVisibleLimit((v) => v + PROJECT_CHATS_BATCH_SIZE)}
              class="flex min-h-7 flex-1 items-center rounded-md px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              {copy.sidebar.list.showMore(nextBatchCount)}
            </button>
          )}
          {isExpanded && (
            <button
              type="button"
              onClick={() => setVisibleLimit(limit)}
              class={cn(
                'flex min-h-7 items-center rounded-md px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground',
                !hasMore && 'flex-1'
              )}
            >
              {copy.sidebar.list.showLess}
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function Sidebar({ dark, onToggleTheme, open }: { dark: boolean; onToggleTheme: () => void; open: boolean }) {
  const [wsDialog, setWsDialog] = useState<{ open: boolean; ws: WorkspaceInfo | null }>({ open: false, ws: null });
  const [projDialog, setProjDialog] = useState<{ open: boolean; proj: ProjectInfo | null }>({ open: false, proj: null });

  const tree = workspaceTree.value;
  const workspaces = tree.workspaces;
  const activeWsId = activeWorkspaceId.value;
  const allThreads = threads.value;
  const { activeWs, wsProjects, wsIds, threadsByProject, standaloneTasks } = useMemo(() => {
    const activeWs = workspaces.find((w) => w.id === activeWsId) ?? workspaces[0] ?? null;
    const wsProjects = activeWs ? tree.projects.filter((p) => p.workspaceId === activeWs.id) : [];
    const allProjectIds = new Set(tree.projects.map((p) => p.id));
    const wsIds = new Set(workspaces.map((w) => w.id));
    /** Chats with no (or a dangling) workspace fall back to the first one. */
    const effWsId = (t: ThreadRow) => (t.workspaceId && wsIds.has(t.workspaceId) ? t.workspaceId : (workspaces[0]?.id ?? null));
    const byProject = new Map<string, ThreadRow[]>();
    const standalone: ThreadRow[] = [];
    for (const t of allThreads) {
      if (t.projectId && allProjectIds.has(t.projectId)) {
        const arr = byProject.get(t.projectId) ?? [];
        arr.push(t);
        byProject.set(t.projectId, arr);
      } else if (!activeWs || effWsId(t) === activeWs.id) {
        standalone.push(t);
      }
    }

    return { activeWs, wsProjects, wsIds, threadsByProject: byProject, standaloneTasks: standalone };
  }, [tree, activeWsId, allThreads]);
  const [peeking, setPeeking] = useState(false);
  const noneKey = `__none__:${activeWs?.id ?? 'default'}`;
  const collapsed = collapsedProjects.value;

  return (
    <div
      class={cn(
        'relative shrink-0 border-r bg-sidebar/80',
        !open && 'pointer-events-none',
        overlayMode() && 'fixed inset-y-0 left-0 z-40 bg-sidebar',
        overlayMode() && open && 'shadow-2xl',
        !dragging.value && 'transition-[width,opacity] duration-[400ms] ease-[var(--ease)]'
      )}
      style={{ width: open ? effSidebarW() : 0, opacity: open ? 1 : 0, borderRightWidth: open ? 1 : 0 }}
    >
      {open && (
        <ResizeHandle edge="right" onDrag={(x) => (sidebarW.value = clamp(x, SIDEBAR.min, sidebarMaxW()))} onReset={() => (sidebarW.value = SIDEBAR.def)} />
      )}
      <div class="h-full overflow-hidden">
        <aside class="flex h-full min-w-0 flex-col" style={{ width: effSidebarW() }}>
          <div class={cn('h-12 shrink-0', open && 'drag')} />
          <div class="space-y-2 px-3">
            <div role="tablist" aria-label={copy.sidebar.nav.mode} class="relative grid grid-cols-2 rounded-lg bg-muted p-1">
              <div
                aria-hidden
                class={cn(
                  'pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-md bg-background shadow-card transition-transform duration-200 ease-[var(--ease)]',
                  appMode.value === 'code' && 'translate-x-full'
                )}
              />
              {THREAD_MODES.map((m) => {
                const Icon = m.id === 'code' ? Code : Briefcase;
                const on = appMode.value === m.id;

                return (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    title={m.hint}
                    class={cn(
                      'relative z-10 flex h-7 items-center justify-center gap-1.5 rounded-md text-[13px] transition-colors',
                      on ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                    )}
                    onClick={() => void setAppMode(m.id)}
                  >
                    <Icon size={13} /> {m.label}
                  </button>
                );
              })}
            </div>
            <Button class="w-full justify-start" variant="outline" onClick={() => void newThread()}>
              <Plus size={14} />
              {copy.sidebar.nav.newChat}
              <kbd class="ml-auto rounded-sm border px-1 font-mono text-[11px] font-normal text-muted-foreground">{copy.sidebar.nav.newChatKeys}</kbd>
            </Button>
            <div class="space-y-1">
              <button
                type="button"
                class="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                onClick={() => (searchOpen.value = true)}
              >
                <Search size={13} />
                <span>{copy.sidebar.nav.search}</span>
                <kbd class="ml-auto rounded-sm border px-1 font-mono text-[11px]">{copy.sidebar.nav.searchKeys}</kbd>
              </button>
              <button
                class={cn(
                  'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors',
                  appPage.value === 'plugins' ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                )}
                aria-current={appPage.value === 'plugins' ? 'page' : undefined}
                onClick={() => openPlugins()}
              >
                <Puzzle size={13} />
                <span>{copy.sidebar.nav.plugins}</span>
              </button>
            </div>
          </div>

          <Menu>
            <MenuTrigger asChild>
              <button class="workspace-selector mx-3 mt-4 flex text-left">
                <span class="workspace-selector-surface flex w-full items-center gap-2 rounded-md px-2 py-1.5">
                  <Layers size={14} class="shrink-0 text-primary" />
                  <span class="flex-1 truncate font-medium">{activeWs?.name ?? copy.sidebar.workspaces.one}</span>
                  <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
                </span>
              </button>
            </MenuTrigger>
            <MenuContent class="w-60">
              <MenuLabel>{copy.sidebar.workspaces.title}</MenuLabel>
              {workspaces.map((w) => (
                <MenuItem key={w.id} onSelect={() => setActiveWorkspace(w.id)}>
                  <Layers size={13} class="text-muted-foreground" />
                  <span class="flex-1 truncate">{w.name}</span>
                  {w.id === activeWs?.id && <Check size={13} class="text-primary" />}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onSelect={() => setWsDialog({ open: true, ws: null })}>
                <Plus size={13} class="text-muted-foreground" />
                {copy.sidebar.workspaces.create}
              </MenuItem>
              {activeWs && (
                <MenuItem onSelect={() => setWsDialog({ open: true, ws: activeWs })}>
                  <Pencil size={13} class="text-muted-foreground" />
                  {copy.sidebar.workspaces.rename}
                </MenuItem>
              )}
              {activeWs && (
                <MenuItem
                  disabled={workspaces.length <= 1}
                  class="text-danger data-[highlighted]:text-danger"
                  onSelect={() => void deleteWorkspace(activeWs.id)}
                >
                  <Trash2 size={13} />
                  {copy.sidebar.workspaces.delete}
                </MenuItem>
              )}
            </MenuContent>
          </Menu>

          <div class="mt-3 flex items-center justify-between px-4">
            <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.sidebar.projects.title}</span>
            {activeWs && (
              <Tip label={copy.sidebar.projects.create}>
                <Button
                  variant="ghost"
                  size="icon"
                  class="-mr-1"

                  aria-label={copy.sidebar.projects.create}
                  onClick={() => setProjDialog({ open: true, proj: null })}
                >
                  <FolderPlus size={13} />
                </Button>
              </Tip>
            )}
          </div>

          <nav class="scroll-y mt-1 flex-1 space-y-2 px-2 pb-2">
            {wsProjects.map((p) => {
              const pThreads = threadsByProject.get(p.id) ?? [];
              const isCollapsed = !!collapsed[p.id];

              return (
                <div key={p.id}>
                  <div class="group flex min-h-7 items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
                    <button class="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggleProjectCollapsed(p.id)}>
                      <ChevronRight size={12} class={cn('shrink-0 transition-transform', !isCollapsed && 'rotate-90')} />
                      <Folder size={13} class={cn('shrink-0', p.folderPath ? 'text-primary' : 'text-muted-foreground')} />
                      <span class="flex-1 truncate text-[13px] font-medium">{p.name}</span>
                    </button>
                    <div class="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex has-[[data-state=open]]:flex">
                      <Tip label={copy.sidebar.projects.newChat}>
                        <Button
                          variant="ghost"
                          size="icon-xs"

                          aria-label={copy.sidebar.projects.newChatIn(p.name)}
                          onClick={() => void newThread(p.id)}
                        >
                          <Plus size={12} />
                        </Button>
                      </Tip>
                      <Menu>
                        <MenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-xs"

                            aria-label={copy.sidebar.projects.options(p.name)}
                          >
                            <MoreHorizontal size={12} />
                          </Button>
                        </MenuTrigger>
                        <MenuContent class="w-44">
                          <MenuItem onSelect={() => void newThread(p.id)}>
                            <Plus size={12} />
                            {copy.sidebar.projects.menuNewChat}
                          </MenuItem>
                          <MenuItem onSelect={() => setProjDialog({ open: true, proj: p })}>
                            <Settings size={12} />
                            {copy.sidebar.projects.settings}
                          </MenuItem>
                          <MenuSeparator />
                          <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => void deleteProject(p.id)}>
                            <Trash2 size={12} />
                            {copy.sidebar.projects.delete}
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                    </div>
                  </div>
                  {!isCollapsed && (
                    <div class="mt-0.5 space-y-0.5 pl-1">
                      <TaskTree list={pThreads} projects={wsProjects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
                      {!pThreads.length && <div class="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.projects.empty}</div>}
                    </div>
                  )}
                </div>
              );
            })}

            {(standaloneTasks.length > 0 || wsProjects.length === 0) && (
              <div>
                <div class="group flex min-h-7 items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
                  <button class="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggleProjectCollapsed(noneKey)}>
                    <ChevronRight size={12} class={cn('shrink-0 transition-transform', !collapsed[noneKey] && 'rotate-90')} />
                    <span class="flex-1 truncate text-[12px] font-medium">{copy.sidebar.list.noProject}</span>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    class="hidden group-hover:grid"

                    aria-label={copy.sidebar.list.newStandalone}
                    onClick={() => void newThread(null)}
                  >
                    <Plus size={12} />
                  </Button>
                </div>
                {!collapsed[noneKey] && (
                  <div class="mt-0.5 space-y-0.5 pl-1">
                    <TaskTree list={standaloneTasks} projects={wsProjects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
                    {!standaloneTasks.length && <div class="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.list.empty}</div>}
                  </div>
                )}
              </div>
            )}
          </nav>

          <div class="relative flex items-center gap-2 border-t p-3">
            {peeking && <Peek onDone={() => setPeeking(false)} />}
            <div class="group/mark flex min-w-0 flex-1 select-none items-center gap-2" onDblClick={() => setPeeking(true)}>
              <div class="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-foreground">
                <Mark size={20} blink={false} />
              </div>
              <span class="min-w-0 flex-1 truncate font-brand text-[15px] font-medium">{theme.brand.shortName}</span>
            </div>
            <Tip label={dark ? copy.sidebar.footer.light : copy.sidebar.footer.dark}>
              <Button variant="ghost" size="icon" onClick={onToggleTheme}>
                {dark ? <Sun size={14} /> : <Moon size={14} />}
              </Button>
            </Tip>
            <Tip label={copy.sidebar.footer.settings}>
              <Button variant="ghost" size="icon" onClick={() => (settingsOpen.value = true)}>
                <Settings size={14} />
              </Button>
            </Tip>
          </div>
        </aside>
      </div>

      <ExportDialog />
      <WorkspaceDialog open={wsDialog.open} onOpenChange={(o) => setWsDialog((d) => ({ ...d, open: o }))} workspace={wsDialog.ws} />
      {activeWs && (
        <ProjectDialog
          open={projDialog.open}
          onOpenChange={(o) => setProjDialog((d) => ({ ...d, open: o }))}
          workspaceId={activeWs.id}
          project={projDialog.proj}
        />
      )}
    </div>
  );
}
