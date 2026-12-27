import { places, placeFilter, placeOf } from '../../state/library';
import { placeLabel } from './PlacePicker';
import { ChevronRight, Cloud, Folder, FolderPlus, MoreHorizontal, Plus, Settings, Trash2 } from 'lucide-preact';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '../../../../shared/ipc';
import { collapsedProjects, deleteProject, newThread, toggleProjectCollapsed } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { TaskTree } from './TaskTree';
import { copy } from '../../../../themes/active';

export function ProjectsHeader({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <div class="mt-3 flex items-center justify-between px-4">
      <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.sidebar.projects.title}</span>
      {canCreate && (
        <Tip label={copy.sidebar.projects.create}>
          <Button
            variant="ghost"
            size="icon"
            class="-mr-1"

            aria-label={copy.sidebar.projects.create}
            onClick={onCreate}
          >
            <FolderPlus size={13} />
          </Button>
        </Tip>
      )}
    </div>
  );
}

/** What every list of chats in the sidebar needs. */
interface ChatListProps {
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  allThreads: ThreadRow[];
}

type ProjectSectionProps = ChatListProps & { project: ProjectInfo; pThreads: ThreadRow[]; onSettings: () => void };

export function ProjectSection({ project, pThreads, onSettings, projects, workspaces, wsIds, allThreads }: ProjectSectionProps) {
  const isCollapsed = !!collapsedProjects.value[project.id];

  return (
    <div>
      <div class="group flex min-h-7 items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
        <button class="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggleProjectCollapsed(project.id)}>
          <ChevronRight size={12} class={cn('shrink-0 transition-transform', !isCollapsed && 'rotate-90')} />
          <Folder size={13} class={cn('shrink-0', project.folderPath ? 'text-primary' : 'text-muted-foreground')} />
          <span class="flex min-w-0 flex-1 items-center gap-1.5">
            <span class="min-w-0 flex-1 truncate text-[13px] font-medium">{project.name}</span>
            {places.value.length > 0 && placeFilter.value === null && placeOf(project.id) && (
              <span class="inline-flex shrink-0 items-center gap-1 rounded border bg-background px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                <Cloud size={10} class="text-primary" />
                <span class="max-w-16 truncate">{placeLabel(placeOf(project.id))}</span>
              </span>
            )}
          </span>
        </button>
        <div class="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex has-[[data-state=open]]:flex">
          <Tip label={copy.sidebar.projects.newChat}>
            <Button
              variant="ghost"
              size="icon-xs"

              aria-label={copy.sidebar.projects.newChatIn(project.name)}
              onClick={() => void newThread(project.id)}
            >
              <Plus size={12} />
            </Button>
          </Tip>
          <Menu>
            <MenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"

                aria-label={copy.sidebar.projects.options(project.name)}
              >
                <MoreHorizontal size={12} />
              </Button>
            </MenuTrigger>
            <MenuContent class="w-44">
              <MenuItem onSelect={() => void newThread(project.id)}>
                <Plus size={12} />
                {copy.sidebar.projects.menuNewChat}
              </MenuItem>
              <MenuItem onSelect={onSettings}>
                <Settings size={12} />
                {copy.sidebar.projects.settings}
              </MenuItem>
              <MenuSeparator />
              <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => void deleteProject(project.id)}>
                <Trash2 size={12} />
                {copy.sidebar.projects.delete}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
      {!isCollapsed && (
        <div class="mt-0.5 space-y-0.5 pl-1">
          <TaskTree list={pThreads} projects={projects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
          {!pThreads.length && <div class="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.projects.empty}</div>}
        </div>
      )}
    </div>
  );
}

/** The chats that belong to no project. */
export function StandaloneSection({ tasks, projects, workspaces, wsIds, allThreads, noneKey }: ChatListProps & { tasks: ThreadRow[]; noneKey: string }) {
  const collapsed = collapsedProjects.value;

  return (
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
          <TaskTree list={tasks} projects={projects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
          {!tasks.length && <div class="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.list.empty}</div>}
        </div>
      )}
    </div>
  );
}
