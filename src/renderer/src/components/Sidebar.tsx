import { Check, ChevronDown, FolderOpen, FolderPlus, Loader2, Moon, Plus, Search, Settings, Sun, Trash2 } from 'lucide-preact'
import { activeId, ago, baseName, newThread, pickWorkspace, removeThread, setWorkspace, settings, settingsOpen, threads } from '@/state'
import { cn } from '@/lib/utils'
import { states } from '@/agent'
import { runningJobs } from '@/jobs'
import { clamp, dragging, SIDEBAR, sidebarW } from '@/layout'
import { ResizeHandle } from './ui/resize'
import { Button } from './ui/button'
import { Tip } from './ui/tooltip'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'

export function Sidebar({ dark, onToggleTheme, open }: { dark: boolean; onToggleTheme: () => void; open: boolean }) {
  return (
    <div
      class={cn('relative shrink-0 border-r bg-sidebar/80', !dragging.value && 'transition-[width,opacity] duration-[400ms] ease-[var(--ease)]')}
      style={{ width: open ? sidebarW.value : 0, opacity: open ? 1 : 0, borderRightWidth: open ? 1 : 0 }}
    >
    {open && <ResizeHandle edge="right" onDrag={(x) => (sidebarW.value = clamp(x, SIDEBAR.min, SIDEBAR.max))} onReset={() => (sidebarW.value = SIDEBAR.def)} />}
    <div class="h-full overflow-hidden">
    <aside class="flex h-full flex-col" style={{ width: sidebarW.value }}>
      <div class="drag h-12 shrink-0" />
      <div class="space-y-2 px-3">
        <Button class="w-full justify-start" variant="outline" onClick={newThread}>
          <Plus size={14} /> New task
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
            <FolderOpen size={14} class="text-primary" />
            <span class="flex-1 truncate font-medium">{baseName(settings.value?.workspace ?? null) ?? 'Choose a workspace'}</span>
            <ChevronDown size={13} class="text-muted-foreground" />
          </button>
        </MenuTrigger>
        <MenuContent class="w-60">
          <MenuLabel>Recent workspaces</MenuLabel>
          {(settings.value?.recents ?? []).map((r) => (
            <MenuItem key={r} onSelect={() => setWorkspace(r)}>
              <FolderOpen size={13} class="text-muted-foreground" />
              <span class="flex-1 truncate">{baseName(r)}</span>
              {r === settings.value?.workspace && <Check size={13} class="text-primary" />}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={pickWorkspace}>
            <FolderPlus size={13} class="text-muted-foreground" /> Open folder…
          </MenuItem>
        </MenuContent>
      </Menu>

      <div class="mt-3 px-4 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        Tasks
      </div>
      <nav class="scroll-y mt-1 flex-1 space-y-0.5 px-2">
        {threads.value.map((t) => {
          const active = t.id === activeId.value
          return (
            <div
              key={t.id}
              role="button"
              tabIndex={0}
              onClick={() => (activeId.value = t.id)}
              class={cn('group flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors', active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60')}
            >
              {states.value[t.id]?.status === 'running' ? <Loader2 size={13} class="shrink-0 animate-spin text-primary" /> : states.value[t.id]?.status === 'approval' ? <span class="grid size-[13px] shrink-0 place-items-center" title="Waiting for you"><span class="size-2 animate-pulse rounded-full bg-warning" /></span> : runningJobs(t.id) > 0 ? <span class="grid size-[13px] shrink-0 place-items-center" title="Background task running"><span class="size-2 animate-pulse rounded-full bg-primary/60" /></span> : <span class="size-[13px] shrink-0" />}
              <span key={t.title} class="enter-soft flex-1 truncate">{t.title}</span>
              <span class="text-[11px] opacity-70 group-hover:hidden">{ago(t.updatedAt)}</span>
              <button
                class="hidden rounded p-0.5 text-muted-foreground hover:text-danger group-hover:block"
                aria-label="Delete task"
                onClick={(e) => {
                  e.stopPropagation()
                  removeThread(t.id)
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          )
        })}
        {!threads.value.length && <div class="px-2 py-3 text-xs text-muted-foreground">No tasks yet</div>}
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
    </div>
  )
}
