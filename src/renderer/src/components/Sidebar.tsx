import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Layers,
  Loader2,
  Moon,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Sun,
  Trash2
} from 'lucide-preact'
import { useState } from 'preact/hooks'
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '../../../shared/ipc'
import {
  activeId,
  activeWorkspaceId,
  ago,
  collapsedProjects,
  deleteProject,
  deleteWorkspace,
  moveThread,
  newThread,
  removeThread,
  selectThread,
  setActiveWorkspace,
  settingsOpen,
  threads,
  toggleProjectCollapsed,
  workspaceTree
} from '@/state'
import { cn } from '@/lib/utils'
import { states } from '@/agent'
import { runningJobs } from '@/jobs'
import { clamp, dragging, SIDEBAR, sidebarW } from '@/layout'
import { ResizeHandle } from './ui/resize'
import { Button } from './ui/button'
import { Tip } from './ui/tooltip'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'
import { ProjectDialog, WorkspaceDialog } from './ProjectDialog'

function TaskRow({ t, projects }: { t: ThreadRow; projects: ProjectInfo[] }) {
  const active = t.id === activeId.value
  const st = states.value[t.id]?.status
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => void selectThread(t.id)}
      class={cn(
        'group flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
        active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60'
      )}
    >
      {st === 'running' ? (
        <Loader2 size={13} class="shrink-0 animate-spin text-primary" />
      ) : st === 'approval' ? (
        <span class="grid size-[13px] shrink-0 place-items-center" title="Waiting for you">
          <span class="size-2 animate-pulse rounded-full bg-warning" />
        </span>
      ) : runningJobs(t.id) > 0 ? (
        <span class="grid size-[13px] shrink-0 place-items-center" title="Background task running">
          <span class="size-2 animate-pulse rounded-full bg-primary/60" />
        </span>
      ) : (
        <span class="size-[13px] shrink-0" />
      )}
      <span key={t.title} class="enter-soft flex-1 truncate text-[13px]">
        {t.title}
      </span>
      <span class="text-[11px] opacity-70 group-hover:hidden">{ago(t.updatedAt)}</span>
      <div class="hidden items-center gap-0.5 group-hover:flex" onClick={(e) => e.stopPropagation()}>
        <Menu>
          <MenuTrigger asChild>
            <button
              class="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Task actions"
            >
              <MoreHorizontal size={12} />
            </button>
          </MenuTrigger>
          <MenuContent class="w-48">
            <MenuLabel>Move to project</MenuLabel>
            {projects.map((p) => (
              <MenuItem key={p.id} disabled={t.projectId === p.id} onSelect={() => void moveThread(t.id, p.id)}>
                <Folder size={12} class="text-muted-foreground" />
                <span class="flex-1 truncate">{p.name}</span>
                {t.projectId === p.id && <Check size={12} class="text-primary" />}
              </MenuItem>
            ))}
            <MenuItem disabled={t.projectId === null} onSelect={() => void moveThread(t.id, null)}>
              <span class="flex-1 truncate">No project</span>
              {t.projectId === null && <Check size={12} class="text-primary" />}
            </MenuItem>
            <MenuSeparator />
            <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => void removeThread(t.id)}>
              <Trash2 size={12} /> Delete task
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
    </div>
  )
}

export function Sidebar({ dark, onToggleTheme, open }: { dark: boolean; onToggleTheme: () => void; open: boolean }) {
  const [wsDialog, setWsDialog] = useState<{ open: boolean; ws: WorkspaceInfo | null }>({ open: false, ws: null })
  const [projDialog, setProjDialog] = useState<{ open: boolean; proj: ProjectInfo | null }>({ open: false, proj: null })

  const tree = workspaceTree.value
  const workspaces = tree.workspaces
  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId.value) ?? workspaces[0] ?? null
  const wsProjects = activeWs ? tree.projects.filter((p) => p.workspaceId === activeWs.id) : []
  const allProjectIds = new Set(tree.projects.map((p) => p.id))
  const standaloneTasks = threads.value.filter((t) => !t.projectId || !allProjectIds.has(t.projectId))
  const collapsed = collapsedProjects.value

  return (
    <div
      class={cn(
        'relative shrink-0 border-r bg-sidebar/80',
        !dragging.value && 'transition-[width,opacity] duration-[400ms] ease-[var(--ease)]'
      )}
      style={{ width: open ? sidebarW.value : 0, opacity: open ? 1 : 0, borderRightWidth: open ? 1 : 0 }}
    >
      {open && (
        <ResizeHandle
          edge="right"
          onDrag={(x) => (sidebarW.value = clamp(x, SIDEBAR.min, SIDEBAR.max))}
          onReset={() => (sidebarW.value = SIDEBAR.def)}
        />
      )}
      <div class="h-full overflow-hidden">
        <aside class="flex h-full flex-col" style={{ width: sidebarW.value }}>
          <div class="drag h-12 shrink-0" />
          <div class="space-y-2 px-3">
            <Button class="w-full justify-start" variant="outline" onClick={() => void newThread()}>
              <Plus size={14} /> New chat
            </Button>
            <div class="flex h-8 items-center gap-2 rounded-md border bg-card px-2.5 text-muted-foreground">
              <Search size={13} />
              <span class="text-[13px]">Search</span>
              <kbd class="ml-auto rounded border px-1 font-mono text-[10px]">⌘K</kbd>
            </div>
          </div>

          <Menu>
            <MenuTrigger asChild>
              <button class="mx-3 mt-4 flex items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent data-[state=open]:bg-accent">
                <Layers size={14} class="shrink-0 text-primary" />
                <span class="flex-1 truncate font-medium">{activeWs?.name ?? 'Workspace'}</span>
                <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
              </button>
            </MenuTrigger>
            <MenuContent class="w-60">
              <MenuLabel>Workspaces</MenuLabel>
              {workspaces.map((w) => (
                <MenuItem key={w.id} onSelect={() => setActiveWorkspace(w.id)}>
                  <Layers size={13} class="text-muted-foreground" />
                  <span class="flex-1 truncate">{w.name}</span>
                  {w.id === activeWs?.id && <Check size={13} class="text-primary" />}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onSelect={() => setWsDialog({ open: true, ws: null })}>
                <Plus size={13} class="text-muted-foreground" /> New workspace…
              </MenuItem>
              {activeWs && (
                <MenuItem onSelect={() => setWsDialog({ open: true, ws: activeWs })}>
                  <Pencil size={13} class="text-muted-foreground" /> Rename workspace…
                </MenuItem>
              )}
              {activeWs && (
                <MenuItem
                  disabled={workspaces.length <= 1}
                  class="text-danger data-[highlighted]:text-danger"
                  onSelect={() => void deleteWorkspace(activeWs.id)}
                >
                  <Trash2 size={13} /> Delete workspace
                </MenuItem>
              )}
            </MenuContent>
          </Menu>

          <div class="mt-3 flex items-center justify-between px-4">
            <span class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Projects</span>
            {activeWs && (
              <Tip label="New project">
                <button
                  class="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label="New project"
                  onClick={() => setProjDialog({ open: true, proj: null })}
                >
                  <FolderPlus size={13} />
                </button>
              </Tip>
            )}
          </div>

          <nav class="scroll-y mt-1 flex-1 space-y-2 px-2 pb-2">
            {wsProjects.map((p) => {
              const pThreads = threads.value.filter((t) => t.projectId === p.id)
              const isCollapsed = !!collapsed[p.id]
              return (
                <div key={p.id}>
                  <div class="group flex items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
                    <button
                      class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      onClick={() => toggleProjectCollapsed(p.id)}
                    >
                      <ChevronRight
                        size={12}
                        class={cn('shrink-0 transition-transform', !isCollapsed && 'rotate-90')}
                      />
                      <Folder
                        size={13}
                        class={cn('shrink-0', p.folderPath ? 'text-primary' : 'text-muted-foreground')}
                      />
                      <span class="flex-1 truncate text-[12.5px] font-medium">{p.name}</span>
                    </button>
                    <div class="hidden items-center gap-0.5 group-hover:flex">
                      <Tip label="New chat in project">
                        <button
                          class="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                          aria-label={`New chat in ${p.name}`}
                          onClick={() => void newThread(p.id)}
                        >
                          <Plus size={12} />
                        </button>
                      </Tip>
                      <Menu>
                        <MenuTrigger asChild>
                          <button
                            class="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                            aria-label={`Project options for ${p.name}`}
                          >
                            <MoreHorizontal size={12} />
                          </button>
                        </MenuTrigger>
                        <MenuContent class="w-44">
                          <MenuItem onSelect={() => void newThread(p.id)}>
                            <Plus size={12} /> New chat
                          </MenuItem>
                          <MenuItem onSelect={() => setProjDialog({ open: true, proj: p })}>
                            <Settings size={12} /> Project settings…
                          </MenuItem>
                          <MenuSeparator />
                          <MenuItem
                            class="text-danger data-[highlighted]:text-danger"
                            onSelect={() => void deleteProject(p.id)}
                          >
                            <Trash2 size={12} /> Delete project
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                    </div>
                  </div>
                  {!isCollapsed && (
                    <div class="mt-0.5 space-y-0.5 pl-3">
                      {pThreads.map((t) => (
                        <TaskRow key={t.id} t={t} projects={wsProjects} />
                      ))}
                      {!pThreads.length && (
                        <div class="px-2 py-1 text-[11.5px] text-muted-foreground/70">No chats yet</div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            {(standaloneTasks.length > 0 || wsProjects.length === 0) && (
              <div>
                <div class="group flex items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground">
                  <button
                    class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    onClick={() => toggleProjectCollapsed('__none__')}
                  >
                    <ChevronRight
                      size={12}
                      class={cn('shrink-0 transition-transform', !collapsed['__none__'] && 'rotate-90')}
                    />
                    <span class="flex-1 truncate text-[12px] font-medium">No project</span>
                  </button>
                  <button
                    class="hidden rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground group-hover:block"
                    aria-label="New standalone chat"
                    onClick={() => void newThread(null)}
                  >
                    <Plus size={12} />
                  </button>
                </div>
                {!collapsed['__none__'] && (
                  <div class="mt-0.5 space-y-0.5 pl-3">
                    {standaloneTasks.map((t) => (
                      <TaskRow key={t.id} t={t} projects={wsProjects} />
                    ))}
                    {!standaloneTasks.length && (
                      <div class="px-2 py-1 text-[11.5px] text-muted-foreground/70">No chats yet</div>
                    )}
                  </div>
                )}
              </div>
            )}
          </nav>

          <div class="flex items-center gap-2 border-t p-3">
            <div class="grid size-7 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
              H
            </div>
            <span class="flex-1 truncate">Hilmy</span>
            <Tip label={dark ? 'Light mode' : 'Dark mode'}>
              <Button variant="ghost" size="icon" onClick={onToggleTheme}>
                {dark ? <Sun size={14} /> : <Moon size={14} />}
              </Button>
            </Tip>
            <Tip label="Settings">
              <Button variant="ghost" size="icon" onClick={() => (settingsOpen.value = true)}>
                <Settings size={14} />
              </Button>
            </Tip>
          </div>
        </aside>
      </div>

      <WorkspaceDialog
        open={wsDialog.open}
        onOpenChange={(o) => setWsDialog((d) => ({ ...d, open: o }))}
        workspace={wsDialog.ws}
      />
      {activeWs && (
        <ProjectDialog
          open={projDialog.open}
          onOpenChange={(o) => setProjDialog((d) => ({ ...d, open: o }))}
          workspaceId={activeWs.id}
          project={projDialog.proj}
        />
      )}
    </div>
  )
}
