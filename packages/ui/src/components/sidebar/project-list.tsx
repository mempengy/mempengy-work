import { ChevronRight, Folder, FolderPlus, MoreHorizontal, Plus, Settings, Trash2 } from 'lucide-react';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '@mempengy/shared/ipc';
import { collapsedProjects, deleteProject, newThread, sourceOf, toggleProjectCollapsed } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { TaskTree } from './TaskTree';
import { copy } from '@mempengy/themes/active';

export function ProjectsHeader({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return (
    <div className="mt-3 flex items-center justify-between px-4">
      <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.sidebar.projects.title}</span>
      {canCreate && (
        <Tip label={copy.sidebar.projects.create}>
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1"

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
      <div className="group flex min-h-7 items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
        <button className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggleProjectCollapsed(project.id)}>
          <ChevronRight size={12} className={cn('shrink-0 transition-transform', !isCollapsed && 'rotate-90')} />
          <Folder size={13} className={cn('shrink-0', sourceOf(project) ? 'text-primary' : 'text-muted-foreground')} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{project.name}</span>
        </button>
        <div className="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex has-[[data-state=open]]:flex">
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
            <MenuContent className="w-44">
              <MenuItem onSelect={() => void newThread(project.id)}>
                <Plus size={12} />
                {copy.sidebar.projects.menuNewChat}
              </MenuItem>
              <MenuItem onSelect={onSettings}>
                <Settings size={12} />
                {copy.sidebar.projects.settings}
              </MenuItem>
              <MenuSeparator />
              <MenuItem className="text-danger data-[highlighted]:text-danger" onSelect={() => void deleteProject(project.id)}>
                <Trash2 size={12} />
                {copy.sidebar.projects.delete}
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>
      {!isCollapsed && (
        <div className="mt-0.5 space-y-0.5 pl-1">
          <TaskTree list={pThreads} projects={projects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
          {!pThreads.length && <div className="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.projects.empty}</div>}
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
      <div className="group flex min-h-7 items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
        <button className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggleProjectCollapsed(noneKey)}>
          <ChevronRight size={12} className={cn('shrink-0 transition-transform', !collapsed[noneKey] && 'rotate-90')} />
          <span className="flex-1 truncate text-[12px] font-medium">{copy.sidebar.list.noProject}</span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          className="hidden group-hover:grid"

          aria-label={copy.sidebar.list.newStandalone}
          onClick={() => void newThread(null)}
        >
          <Plus size={12} />
        </Button>
      </div>
      {!collapsed[noneKey] && (
        <div className="mt-0.5 space-y-0.5 pl-1">
          <TaskTree list={tasks} projects={projects} workspaces={workspaces} wsIds={wsIds} allThreads={allThreads} />
          {!tasks.length && <div className="px-2 py-1 text-xs text-muted-foreground/70">{copy.sidebar.list.empty}</div>}
        </div>
      )}
    </div>
  );
}
