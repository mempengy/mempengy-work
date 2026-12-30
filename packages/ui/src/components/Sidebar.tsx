import { PlaceSwitch } from './sidebar/PlacePicker';
import { useMemo, useState } from 'react';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '@mempengy/shared/ipc';
import { activeWorkspaceId, threads, workspaceTree } from '@/state';
import { loadNextPage, placeFilter, placeOf, threadWorkspace } from '../state/library';
import { cn } from '@/lib/utils';
import { clamp, dragging, effSidebarW, overlayMode, SIDEBAR, sidebarMaxW, sidebarMinW, sidebarW, windowResizing } from '@/layout';
import { ResizeHandle } from './ui/resize';
import { ProjectDialog } from './ProjectDialog';
import { WorkspaceDialog } from './WorkspaceDialog';
import { ExportDialog } from './ExportDialog';
import { SidebarNav } from './sidebar/SidebarNav';
import { WorkspaceMenu } from './sidebar/WorkspaceMenu';
import { ProjectSection, ProjectsHeader, StandaloneSection } from './sidebar/project-list';
import { SidebarFooter } from './sidebar/SidebarFooter';

/** The active workspace, its projects, and every chat sorted into a project or the loose list. */
function useWorkspaceChats() {
  const tree = workspaceTree.value;
  const workspaces = tree.workspaces;
  const activeWsId = activeWorkspaceId.value;
  const activePlace = placeFilter.value;
  const allThreads = threads.value;
  const { placeWorkspaces, activeWs, wsProjects, wsIds, threadsByProject, standaloneTasks } = useMemo(() => {
    const placeWorkspaces = workspaces.filter((workspace) => placeOf(workspace.id) === activePlace);
    const activeWs = placeWorkspaces.find((workspace) => workspace.id === activeWsId) ?? placeWorkspaces[0] ?? null;
    const wsProjects = activeWs ? tree.projects.filter((project) => project.workspaceId === activeWs.id) : [];
    const allProjectIds = new Set(tree.projects.map((project) => project.id));
    const wsIds = new Set(placeWorkspaces.map((workspace) => workspace.id));
    const byProject = new Map<string, ThreadRow[]>();
    const standalone: ThreadRow[] = [];
    for (const thread of allThreads) {
      if (placeOf(thread.id) !== activePlace) {
        continue;
      }

      if (thread.projectId && allProjectIds.has(thread.projectId)) {
        const group = byProject.get(thread.projectId) ?? [];
        group.push(thread);
        byProject.set(thread.projectId, group);
      } else if (!activeWs || threadWorkspace(thread) === activeWs.id) {
        standalone.push(thread);
      }
    }

    return { placeWorkspaces, activeWs, wsProjects, wsIds, threadsByProject: byProject, standaloneTasks: standalone };
    // oxlint-disable-next-line react/exhaustive-deps -- `workspaces` comes from `tree`, which is listed
  }, [tree, activeWsId, allThreads, activePlace]);

  return { workspaces: placeWorkspaces, allThreads, activeWs, wsProjects, wsIds, threadsByProject, standaloneTasks };
}

function sidebarClass(open: boolean) {
  const isOverlay = overlayMode();

  return cn(
    'relative shrink-0 border-r bg-sidebar/80',
    !open && 'pointer-events-none',
    isOverlay && 'fixed inset-y-0 left-0 z-40 bg-sidebar',
    isOverlay && open && 'shadow-2xl',
    !dragging.value && !windowResizing.value && 'transition-[width,opacity] duration-[400ms] ease-[var(--ease)]'
  );
}

export function Sidebar({ dark, onToggleTheme, open }: { dark: boolean; onToggleTheme: () => void; open: boolean }) {
  const [wsDialog, setWsDialog] = useState<{ open: boolean; ws: WorkspaceInfo | null }>({ open: false, ws: null });
  const [projDialog, setProjDialog] = useState<{ open: boolean; proj: ProjectInfo | null }>({ open: false, proj: null });
  const { workspaces, allThreads, activeWs, wsProjects, wsIds, threadsByProject, standaloneTasks } = useWorkspaceChats();
  const noneKey = `__none__:${activeWs?.id ?? 'default'}`;
  const chatList = { projects: wsProjects, workspaces, wsIds, allThreads };

  return (
    <div className={sidebarClass(open)} style={{ width: open ? effSidebarW() : 0, opacity: open ? 1 : 0, borderRightWidth: open ? 1 : 0 }}>
      {open && (
        <ResizeHandle
          edge="right"
          onDrag={(clientX) => (sidebarW.value = clamp(clientX, sidebarMinW(), sidebarMaxW()))}
          onReset={() => (sidebarW.value = SIDEBAR.def)}
        />
      )}
      <div className="h-full overflow-hidden">
        <aside className="flex h-full min-w-0 flex-col" style={{ width: effSidebarW() }}>
          <div className={cn('mb-2.5 h-12 shrink-0 border-b', open && 'drag')} />
          <PlaceSwitch />
          <SidebarNav />
          <WorkspaceMenu
            workspaces={workspaces}
            activeWs={activeWs}
            onCreate={() => setWsDialog({ open: true, ws: null })}
            onRename={(workspace) => setWsDialog({ open: true, ws: workspace })}
          />
          <ProjectsHeader canCreate={!!activeWs} onCreate={() => setProjDialog({ open: true, proj: null })} />

          <nav
            className="scroll-y mt-1 flex-1 space-y-2 px-2 pb-2"
            onScroll={({ currentTarget }) => {
              if (currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 200) {
                void loadNextPage();
              }
            }}
          >
            {wsProjects.map((project) => (
              <ProjectSection
                key={project.id}
                project={project}
                pThreads={threadsByProject.get(project.id) ?? []}
                onSettings={() => setProjDialog({ open: true, proj: project })}
                {...chatList}
              />
            ))}

            {(standaloneTasks.length > 0 || wsProjects.length === 0) && <StandaloneSection tasks={standaloneTasks} noneKey={noneKey} {...chatList} />}
          </nav>

          <SidebarFooter dark={dark} onToggleTheme={onToggleTheme} />
        </aside>
      </div>

      <ExportDialog />
      <WorkspaceDialog open={wsDialog.open} onOpenChange={(isOpen) => setWsDialog((dialog) => ({ ...dialog, open: isOpen }))} workspace={wsDialog.ws} />
      {activeWs && (
        <ProjectDialog
          open={projDialog.open}
          onOpenChange={(isOpen) => setProjDialog((dialog) => ({ ...dialog, open: isOpen }))}
          workspaceId={activeWs.id}
          project={projDialog.proj}
        />
      )}
    </div>
  );
}
