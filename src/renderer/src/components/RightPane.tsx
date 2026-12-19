import * as Tabs from '@radix-ui/react-tabs'
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  Files,
  Globe,
  Lock,
  MoreHorizontal,
  Plus,
  RotateCw,
  Hand,
  History,
  Download,
  GripVertical,
  Folder,
  MessageSquare,
  ChevronRight
} from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeId, baseName, invoke, settings } from '@/state'
import { filesTick, stateOf } from '@/agent'
import { diffLines } from '@/lib/diff'
import type { FileChange, FileNode } from '../../../shared/ipc'
import { CHAT_MIN, clamp, dragging, overlays, PANE, paneTab, paneW, sidebarW } from '@/layout'
import { ResizeHandle } from './ui/resize'
import { commentsOpen, openCount } from './Comments'
import { ArtifactEditor, artifactTitle, downloadArtifact, historyOpen } from './ArtifactEditor'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

const tab =
  'relative z-10 flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground data-[state=active]:text-foreground'

/** In Electron, the page is a native WebContentsView laid over this slot; we only report its bounds. */
function BrowserSlot({ visible }: { visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !window.pengy) return
    // Position changes (pane/sidebar animations) don't trigger ResizeObserver, so poll per frame
    // and only message main when the rect actually changed.
    let last = ''
    let raf = 0
    const tick = () => {
      const r = el.getBoundingClientRect()
      const b = visible && !dragging.value && overlays.value === 0 && r.width > 0 ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null
      const key = JSON.stringify(b)
      if (key !== last) {
        last = key
        void window.pengy!.invoke('browser:bounds', b)
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      void window.pengy!.invoke('browser:bounds', null)
    }
  }, [visible])
  return <div ref={ref} class="m-3 flex-1 overflow-hidden rounded-lg border-2 border-primary" />
}

function Browser({ live }: { live: boolean }) {
  return (
    <div class="flex h-full flex-col">
      <div class="flex items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon">
          <ArrowLeft size={14} />
        </Button>
        <Button variant="ghost" size="icon">
          <ArrowRight size={14} />
        </Button>
        <Button variant="ghost" size="icon">
          <RotateCw size={13} />
        </Button>
        <div class="mx-1 flex h-7 flex-1 items-center gap-1.5 rounded-md bg-muted px-2.5 text-xs">
          <Lock size={11} class="text-muted-foreground" /> globex.io/plans
        </div>
        <Button size="sm" variant="outline">
          <Hand size={12} /> Take over
        </Button>
      </div>
      {window.pengy ? <BrowserSlot visible={live} /> : <div class="relative m-3 flex-1 overflow-hidden rounded-lg border-2 border-primary bg-white text-neutral-800 shadow-sm">
        <div class="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-full bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground">
          <span class="size-1.5 animate-pulse rounded-full bg-white" /> Agent is controlling this tab
        </div>
        <div class="px-10 pb-6 pt-16 text-center">
          <div class="text-2xl font-bold">Simple, transparent pricing</div>
          <div class="mt-1 text-sm text-neutral-500">Pick the plan that fits your team</div>
          <div class="mt-6 grid grid-cols-3 gap-3 text-left">
            {[
              ['Starter', '$0'],
              ['Business', '$24'],
              ['Enterprise', 'Custom']
            ].map(([n, p], i) => (
              <div
                key={n}
                class={cn(
                  'rounded-lg border p-3',
                  i === 1 && 'border-2 border-sky-500 ring-4 ring-amber-300/60'
                )}
              >
                <div class="text-xs text-neutral-500">{n}</div>
                <div class="mt-1 text-xl font-bold">{p}</div>
                <div class="mt-2 space-y-1 text-[11px] text-neutral-500">
                  <div>Unlimited projects</div>
                  <div>Priority support</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>}
    </div>
  )
}

function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([])
  const [changes, setChanges] = useState<FileChange[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const id = activeId.value
  const tick = filesTick.value
  const ws = settings.value?.workspace
  useEffect(() => {
    let dead = false
    void invoke('files:tree').then((t) => !dead && setTree(t))
    void (id ? invoke('files:changes', id) : Promise.resolve([])).then((c) => !dead && setChanges(c))
    return () => void (dead = true)
  }, [id, tick, ws])
  const badge = new Map(changes.map((c) => [c.path, c.status]))
  const sel = changes.find((c) => c.path === open)
  return (
    <div class="scroll-y h-full p-3">
      {changes.length > 0 && (
        <div class="mb-3">
          <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Changed in this task</div>
          {changes.map((c) => (
            <div key={c.path}>
              <button
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                onClick={() => setOpen(open === c.path ? null : c.path)}
              >
                <ChevronRight size={12} class={cn('text-muted-foreground transition-transform', open === c.path && 'rotate-90')} />
                <span class="flex-1 truncate">{c.path}</span>
                <span class={cn('font-mono text-[10px]', c.status === 'A' ? 'text-success' : 'text-warning')}>{c.status}</span>
              </button>
              {open === c.path && sel && <DiffView c={sel} />}
            </div>
          ))}
        </div>
      )}
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{baseName(ws ?? null) ?? 'Workspace'}</div>
      {tree.length === 0 && <div class="px-2 py-2 text-muted-foreground">No files yet.</div>}
      <div class="space-y-0.5">
        {tree.map((f) => (
          <div key={f.path} class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent" style={{ paddingLeft: `${8 + f.depth * 16}px` }}>
            {f.dir ? <Folder size={14} class="text-primary" /> : <FileText size={14} class="text-muted-foreground" />}
            <span class="flex-1 truncate">{f.name}</span>
            {badge.has(f.path) && <span class={cn('font-mono text-[10px]', badge.get(f.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(f.path)}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

function DiffView({ c }: { c: FileChange }) {
  const lines = diffLines(c.before, c.after)
  return (
    <pre class="enter-soft mx-2 mb-2 max-h-72 overflow-auto rounded-md border bg-muted/40 py-1 font-mono text-[11px] leading-5 select-text">
      {lines.map((l, i) => (
        <div key={i} class={cn('whitespace-pre px-2', l.kind === '+' && 'bg-success/15 text-success', l.kind === '-' && 'bg-destructive/15 text-destructive')}>
          {l.kind}{' '}{l.text}
        </div>
      ))}
    </pre>
  )
}

const TABS = [
  { v: 'artifact', label: 'Document', icon: FileText },
  { v: 'browser', label: 'Browser', icon: Globe },
  { v: 'files', label: 'Files', icon: Files }
] as const


export function RightPane({ open, dark, sidebarOpen }: { open: boolean; dark: boolean; sidebarOpen: boolean }) {
  const maxW = () => Math.max(PANE.min, Math.min(PANE.max, innerWidth - (sidebarOpen ? sidebarW.value : 0) - CHAT_MIN))
  const w = Math.min(paneW.value, maxW())
  const tabValue = paneTab.value
  const setTab = (v: string) => (paneTab.value = v)
  const list = useRef<HTMLDivElement>(null)
  const [ind, setInd] = useState({ x: 0, w: 0, ready: false })
  // A dot on a background tab while the agent is actively using it.
  const runningTools = stateOf(activeId.value).blocks.filter((b) => b.kind === 'tool' && b.state === 'running') as { name: string }[]
  const activity: Record<string, boolean> = {
    artifact: runningTools.some((t) => t.name.startsWith('artifact_')),
    browser: runningTools.some((t) => t.name.startsWith('browser_')),
    files: runningTools.some((t) => ['write_file', 'edit_file', 'read_file', 'delete'].includes(t.name))
  }

  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(`[data-value="${tabValue}"]`)
    if (el) setInd({ x: el.offsetLeft, w: el.offsetWidth, ready: true })
  }, [tabValue, artifactTitle.value, w])

  return (
    <div
      class={cn('relative shrink-0 border-l bg-card', !dragging.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)]')}
      style={{ width: open ? w : 0, opacity: open ? 1 : 0, borderLeftWidth: open ? 1 : 0 }}
    >
      {open && <ResizeHandle edge="left" onDrag={(x) => (paneW.value = clamp(innerWidth - x, PANE.min, maxW()))} onReset={() => (paneW.value = PANE.def)} />}
      <div class="h-full overflow-hidden">
      <Tabs.Root value={tabValue} onValueChange={setTab} class="flex h-full flex-col" style={{ width: w }}>
        <div class="drag flex h-12 shrink-0 items-center gap-1 border-b px-3">
          <Tabs.List ref={list} class="no-drag relative flex min-w-0 items-center gap-1">
            <div
              class={cn('absolute left-0 top-0 h-8 rounded-md bg-accent', ind.ready ? 'transition-[transform,width] duration-300 ease-[var(--ease)]' : '')}
              style={{ width: ind.w, transform: `translateX(${ind.x}px)` }}
            />
            {TABS.map(({ v, label: base, icon: Icon }) => {
              const label = v === 'artifact' ? artifactTitle.value ?? base : base
              return (
              <Tabs.Trigger key={v} value={v} data-value={v} class={cn(tab, v === 'artifact' ? 'max-w-[190px]' : 'shrink-0')} title={label}>
                <Icon size={14} class="shrink-0" /> <span class="truncate">{label}</span>
                <span
                  class={cn('size-1.5 rounded-full bg-primary transition-all duration-300', activity[v] && tabValue !== v ? 'scale-100 animate-pulse opacity-100' : 'w-0 scale-0 opacity-0')}
                />
              </Tabs.Trigger>
              )
            })}
          </Tabs.List>
          <Button variant="ghost" size="icon">
            <Plus size={14} />
          </Button>
          <div class="ml-auto flex items-center gap-0.5">
            <Button variant="ghost" size="icon" class="relative" onClick={() => (commentsOpen.value = !commentsOpen.value)}>
              <MessageSquare size={14} />
              {openCount() > 0 && <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">{openCount()}</span>}
            </Button>
            <Button variant="ghost" size="icon" onClick={() => (historyOpen.value = !historyOpen.value)}>
              <History size={14} />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => void downloadArtifact()}>
              <Download size={14} />
            </Button>
            <Button variant="ghost" size="icon">
              <MoreHorizontal size={14} />
            </Button>
          </div>
        </div>
        <Tabs.Content value="artifact" class="enter-soft min-h-0 flex-1">
          <ArtifactEditor dark={dark} />
        </Tabs.Content>
        <Tabs.Content value="browser" class="enter-soft min-h-0 flex-1">
          <Browser live={open} />
        </Tabs.Content>
        <Tabs.Content value="files" class="enter-soft min-h-0 flex-1">
          <FilesTab />
        </Tabs.Content>
      </Tabs.Root>
      </div>
    </div>
  )
}
