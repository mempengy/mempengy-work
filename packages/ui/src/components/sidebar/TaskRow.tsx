import { Check, CircleAlert, Download, Folder, GitFork, Layers, Loader2, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { renderSurface } from '@/surface';
import { activeId, appPage, ago, moveThread, moveThreadWorkspace, removeThread, renameThread, selectThread } from '@/state';
import { currentWindowId, isThreadDragging, openCountForThread, splitPaneWithThread, suppressNativeDragImage } from '@/state/pane-workspace';
import { getDragEndPoint, PANE_DRAG_MIME, serializePaneDrag } from '@mempengy/shared/pane-drag';
import { cn } from '@/lib/utils';
import { forkThread, statusOf } from '@/agent';
import { isStartingRun } from '@/session-progress';
import { runningJobs } from '@/jobs';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { isPlaceStale, placeOf } from '@/state/library';
import { exportTarget } from '../ExportDialog';
import { copy } from '@mempengy/themes/active';

const INDICATOR_CLASS =
  'absolute inset-0 grid place-items-center opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0';

/** What the end of a chat row shows until it is hovered: what the chat is doing, or when it last changed. */
function rowIndicator(status: string | undefined, threadId: string, updatedAt: number) {
  if (status === 'running' || isStartingRun(threadId)) {
    return (
      <span className={INDICATOR_CLASS} title={copy.sidebar.row.working} aria-label={copy.sidebar.row.working}>
        <Loader2 size={13} className="animate-spin text-primary" />
      </span>
    );
  }

  if (status === 'approval') {
    return (
      <span className={INDICATOR_CLASS} title={copy.sidebar.row.waiting} aria-label={copy.sidebar.row.waiting}>
        <span className="size-2 animate-pulse rounded-full bg-warning" />
      </span>
    );
  }

  if (runningJobs(threadId) > 0) {
    return (
      <span className={INDICATOR_CLASS} title={copy.sidebar.row.backgroundTask} aria-label={copy.sidebar.row.backgroundTask}>
        <span className="size-2 animate-pulse rounded-full bg-primary/60" />
      </span>
    );
  }

  return (
    <span className="absolute inset-0 flex items-center justify-end text-[11px] opacity-70 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0">
      {ago(updatedAt)}
    </span>
  );
}

/** The title of a chat row while it is being edited. Ends once: on Enter, Escape or blur. */
function RenameRow({ t, onDone }: { t: ThreadRow; onDone: () => void }) {
  const renameRef = useRef<HTMLInputElement>(null);
  const renameDone = useRef(false);
  useEffect(() => {
    renameDone.current = false;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, []);
  const commitRename = (value: string) => {
    if (renameDone.current) {
      return;
    }

    renameDone.current = true;
    onDone();
    void renameThread(t.id, value);
  };

  const cancelRename = () => {
    if (renameDone.current) {
      return;
    }

    renameDone.current = true;
    onDone();
  };

  return (
    <div className="flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 py-0.5" onClick={(e) => e.stopPropagation()}>
      {t.parentId && (
        <span className="grid size-[13px] shrink-0 place-items-center text-muted-foreground/70">
          <GitFork size={11} />
        </span>
      )}
      <Input
        ref={renameRef}
        className="h-7 px-2 text-[13px]"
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

interface RowMenuProps {
  t: ThreadRow;
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  onRename: () => void;
}

function RowMenuItems({ t, projects, workspaces, wsIds, onRename }: RowMenuProps) {
  const effWsId = t.workspaceId && wsIds.has(t.workspaceId) ? t.workspaceId : (workspaces[0]?.id ?? null);

  return (
    <>
      <MenuLabel>{copy.sidebar.row.moveToProject}</MenuLabel>
      {projects.map((project) => (
        <MenuItem key={project.id} disabled={t.projectId === project.id} onSelect={() => void moveThread(t.id, project.id)}>
          <Folder size={12} className="text-muted-foreground" />
          <span className="flex-1 truncate">{project.name}</span>
          {t.projectId === project.id && <Check size={12} className="text-primary" />}
        </MenuItem>
      ))}
      <MenuItem disabled={t.projectId === null} onSelect={() => void moveThread(t.id, null)}>
        <span className="flex-1 truncate">{copy.sidebar.row.noProject}</span>
        {t.projectId === null && <Check size={12} className="text-primary" />}
      </MenuItem>
      {workspaces.length > 1 && (
        <>
          <MenuSeparator />
          <MenuLabel>{copy.sidebar.row.moveToWorkspace}</MenuLabel>
          {workspaces.map((workspace) => (
            <MenuItem key={workspace.id} disabled={effWsId === workspace.id} onSelect={() => void moveThreadWorkspace(t.id, workspace.id)}>
              <Layers size={12} className="text-muted-foreground" />
              <span className="flex-1 truncate">{workspace.name}</span>
              {effWsId === workspace.id && <Check size={12} className="text-primary" />}
            </MenuItem>
          ))}
        </>
      )}
      <MenuSeparator />
      <MenuItem onSelect={onRename}>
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
      <MenuItem className="text-danger data-[highlighted]:text-danger" onSelect={() => void removeThread(t.id)}>
        <Trash2 size={12} />
        {copy.sidebar.row.delete}
      </MenuItem>
    </>
  );
}

interface TaskRowProps {
  t: ThreadRow;
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  depth?: number;
  parentTitle?: string;
}

function RowTitle({ t, depth, parentTitle }: { t: ThreadRow; depth: number; parentTitle?: string }) {
  // The cloud did not answer the last time its chats were read, so this row may be out of date.
  const isStale = isPlaceStale(placeOf(t.id));

  return (
    <span key={t.title} className="enter-soft min-w-0 flex-1">
      <span className="flex items-center gap-1 truncate text-[13px]">
        {isStale && <CircleAlert size={12} className="shrink-0 text-muted-foreground" aria-label={copy.dialogs.workspace.hostUnavailable} />}
        <span className="truncate">{t.title}</span>
      </span>
      {t.parentId && depth === 0 && (
        <span className="block truncate text-[11px] text-muted-foreground/70">
          {parentTitle ? copy.sidebar.row.forkedFrom(parentTitle) : copy.sidebar.row.forked}
        </span>
      )}
    </span>
  );
}

function OpenPaneBadge({ openCount, isActive }: { openCount: number; isActive: boolean }) {
  if (openCount > 1) {
    return (
      <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-[10px] font-medium text-primary" title={copy.sidebar.row.openInPanes(openCount)}>
        {openCount}×
      </span>
    );
  }

  if (!isActive && openCount === 1) {
    return <span className="size-1.5 shrink-0 rounded-full bg-primary/70" title={copy.sidebar.row.openInAnotherPane} />;
  }

  return null;
}

export function TaskRow({ t, projects, workspaces, wsIds, depth = 0, parentTitle }: TaskRowProps) {
  const active = t.id === activeId.value && appPage.value === 'chat';
  const openCount = openCountForThread(t.id);
  const st = statusOf(t.id);
  const [renaming, setRenaming] = useState(false);

  if (renaming) {
    return <RenameRow t={t} onDone={() => setRenaming(false)} />;
  }

  const handleDragStart = (e: ReactDragEvent) => {
    if (!e.dataTransfer) {
      return;
    }

    const payload = serializePaneDrag({
      threadId: t.id,
      sourceWindowId: currentWindowId.value,
      sourcePaneId: null,
      sourceType: 'sidebar',
      isCopy: true
    });
    e.dataTransfer.setData(PANE_DRAG_MIME, payload);
    e.dataTransfer.effectAllowed = 'copyMove';
    suppressNativeDragImage(e.dataTransfer);
    isThreadDragging.value = true;
    if (renderSurface() === 'electron') {
      void api.windows.setDragActive(true, t.title);
    }
  };

  const handleDragEnd = (e: ReactDragEvent) => {
    isThreadDragging.value = false;
    if (renderSurface() === 'electron') {
      void api.windows.setDragActive(false);
      void api.windows.tearOut({
        dropPoint: getDragEndPoint(e),
        threadId: t.id,
        sourcePaneId: null,
        isCopy: true
      });
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) {
          splitPaneWithThread(t.id, 'right');

          return;
        }

        void selectThread(t.id);
      }}
      title={copy.sidebar.row.dragTitle}
      className={cn(
        'group relative flex min-h-8 w-full cursor-default items-center gap-2 rounded-md px-2.5 py-1 text-left transition-colors',
        active
          ? 'bg-card font-medium text-foreground shadow-card before:absolute before:inset-y-1.5 before:left-0 before:w-[2.5px] before:rounded-full before:bg-primary dark:bg-accent dark:shadow-none'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
      )}
    >
      {t.parentId && (
        <span
          className="grid size-[13px] shrink-0 place-items-center text-muted-foreground/70"
          title={parentTitle ? copy.sidebar.row.forkedFromTitle(parentTitle) : copy.sidebar.row.forkedTitle}
        >
          <GitFork size={11} />
        </span>
      )}
      <RowTitle t={t} depth={depth} parentTitle={parentTitle} />
      <OpenPaneBadge openCount={openCount} isActive={active} />
      <div className="relative ml-auto h-5 w-10 shrink-0">
        {rowIndicator(st, t.id, t.updatedAt)}
        <div
          className="invisible absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 has-[[data-state=open]]:visible has-[[data-state=open]]:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={copy.sidebar.row.actions}>
                <MoreHorizontal size={12} />
              </Button>
            </MenuTrigger>
            <MenuContent className="w-48">
              <RowMenuItems t={t} projects={projects} workspaces={workspaces} wsIds={wsIds} onRename={() => setRenaming(true)} />
            </MenuContent>
          </Menu>
        </div>
      </div>
    </div>
  );
}
