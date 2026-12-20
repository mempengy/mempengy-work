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
  LayoutGrid,
  Monitor,
  Download,
  GripVertical,
  Users,
  Folder,
  MessageSquare,
  MessageSquarePlus,
  ChevronRight,
  ListTodo,
  Square,
  Trash2,
  Undo2,
  Workflow,
  X
} from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeId, activeProject, baseName, removeThread, threads } from '@/state'
import { createSideChat, ensureLoaded, filesTick, sendThreadMessage, stateOf, stopThread } from '@/agent'
import { diffLines } from '@/lib/diff'
import type { FileChange, FileNode, SideChatInfo } from '../../../shared/ipc'
import { clamp, dragging, overlays, PANE, paneMaxW, paneOpen, paneW, vw } from '@/layout'
import { docList, useDocSync } from '@/docs'
import { jobs, jobsOf, killJob, runningJobs } from '@/jobs'
import { browserInfo, browserLabel, closeBrowserView, navigateTab } from '@/browser'
import { activateTab, closeTab, forgetTab, keyOf, layoutOf, openTab, reopenTab, updateSideChatTitle, type Tab } from '@/tabs'
import { ResizeHandle } from './ui/resize'
import { commentsOpen, openCount } from './Comments'
import { FilePreview, PREVIEWABLE } from './FilePreview'
import { TraceView } from './TraceView'
import { findTask } from '../../../shared/transcript'
import { ArtifactEditor, downloadArtifact, historyOpen } from './ArtifactEditor'
import { FlowEditor, downloadFlow, flowHistoryOpen } from './FlowEditor'
import { A2UIEditor, a2uiHistoryOpen, downloadA2UI } from './A2UIEditor'
import { HtmlPreview, downloadHtml, htmlHistoryOpen } from './HtmlPreview'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'
import { Blocks, ThinkingRow } from './chat/messages'
import { AskPanel } from './chat/ask'
import { useStickToBottom } from './ui/motion'
import { withQuotes } from '@/quotes'
import { shouldShowThinking, type Block } from '../../../shared/transcript'
import { api } from '@/api'
import { assertNever } from '../../../shared/assert-never'
import { elapsed, roundedBounds, sameBounds, when, type Bounds } from '@/lib/format'
import { FakeBrowserPage } from '../dev/FakeBrowserPage'

/** In Electron, the page is a native WebContentsView laid over this slot; we only report its bounds. */
function BrowserSlot({ tabId, visible }: { tabId: string; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !window.pengy) return
    // Position changes (pane/sidebar animations) don't trigger ResizeObserver, so poll per frame
    // and only message main when the rect actually changed.
    let last: Bounds | null | undefined // undefined until the first report, so a hidden slot still tells main once
    let raf = 0
    const tick = () => {
      const r = el.getBoundingClientRect()
      const shown = visible && !dragging.value && overlays.value === 0 && r.width > 0
      const b = shown ? roundedBounds(r) : null
      if (last === undefined || !sameBounds(b, last)) {
        last = b
        void api.browser.bounds(tabId, b)
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      void api.browser.bounds(tabId, null)
    }
  }, [visible, tabId])
  return <div ref={ref} class="m-3 flex-1 overflow-hidden rounded-lg border-2 border-primary" />
}

/** One browser tab: address bar and navigation on top, the page below. The page is created on first show, from the saved address. */
function Browser({ tab, live }: { tab: Extract<Tab, { kind: 'browser' }>; live: boolean }) {
  const thread = activeId.value
  const info = browserInfo.value[tab.id]
  const url = info?.url ?? tab.url ?? ''
  const [draft, setDraft] = useState<string | null>(null) // what the user is typing; null = show the page's address
  useEffect(() => {
    if (thread) void api.browser.open(thread, tab.id, tab.url).catch(() => {})
  }, [thread, tab.id])
  const go = (v: string) => {
    setDraft(null)
    if (v.trim()) void navigateTab(tab.id, v.trim())
  }
  const nav = (a: 'back' | 'forward' | 'reload' | 'stop') => void api.browser.nav(tab.id, a)
  return (
    <div class="flex h-full flex-col">
      <div class="flex items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon" disabled={!info?.canBack} onClick={() => nav('back')} title="Back">
          <ArrowLeft size={14} />
        </Button>
        <Button variant="ghost" size="icon" disabled={!info?.canForward} onClick={() => nav('forward')} title="Forward">
          <ArrowRight size={14} />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => nav(info?.loading ? 'stop' : 'reload')} title={info?.loading ? 'Stop' : 'Reload'}>
          {info?.loading ? <X size={14} /> : <RotateCw size={13} />}
        </Button>
        <label class="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted px-2.5 text-xs focus-within:ring-2 focus-within:ring-ring">
          <Lock size={11} class={cn('shrink-0', url.startsWith('https:') ? 'text-success' : 'text-muted-foreground')} />
          <input
            value={draft ?? url}
            placeholder="Search or enter address"
            spellcheck={false}
            class="min-w-0 flex-1 bg-transparent outline-none"
            onFocus={(e) => (e.target as HTMLInputElement).select()}
            onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') go((e.target as HTMLInputElement).value)
              if (e.key === 'Escape') (setDraft(null), (e.target as HTMLInputElement).blur())
            }}
          />
        </label>
        <Button size="sm" variant={info?.controlled ? 'default' : 'outline'} onClick={() => void api.browser.control(tab.id, !info?.controlled)} title={info?.controlled ? 'Let the agent use this tab again' : info?.busy ? 'Stop the agent using this tab' : 'Use this tab yourself; the agent is paused on it'}>
          <Hand size={12} /> {info?.controlled ? 'Hand back' : info?.busy ? 'Stop' : 'Take over'}
        </Button>
      </div>
      {window.pengy ? <BrowserSlot tabId={tab.id} visible={live} /> : <FakeBrowserPage />}
    </div>
  )
}

function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([])
  const [changes, setChanges] = useState<FileChange[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const id = activeId.value
  const tick = filesTick.value
  const proj = activeProject()
  useEffect(() => {
    let dead = false
    void api.files.tree(id ?? undefined).then((t) => !dead && setTree(t))
    void (id ? api.files.changes(id) : Promise.resolve([])).then((c) => !dead && setChanges(c))
    return () => void (dead = true)
  }, [id, tick, proj?.id, proj?.folderPath])
  const badge = new Map(changes.map((c) => [c.path, c.status]))
  const sel = changes.find((c) => c.path === open)
  return (
    <div class="scroll-y h-full p-3">
      {changes.length > 0 && (
        <div class="mb-3">
          <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Changed in this chat</div>
          {changes.map((c) => (
            <div key={c.path}>
              <button
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                onClick={() => setOpen(open === c.path ? null : c.path)}
              >
                <ChevronRight size={12} class={cn('text-muted-foreground transition-transform', open === c.path && 'rotate-90')} />
                <span class="flex-1 truncate">{c.path}</span>
                <span class={cn('font-mono text-[11px]', c.status === 'A' ? 'text-success' : 'text-warning')}>{c.status}</span>
              </button>
              {open === c.path && sel && <DiffView c={sel} />}
            </div>
          ))}
        </div>
      )}
      <div class="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{proj ? (baseName(proj.folderPath) ?? proj.name) : 'Chat files'}</div>
      {tree.length === 0 && (
        <div class="enter-soft flex flex-col items-center gap-1 px-6 py-12 text-center">
          <Files size={20} class="mb-1 text-muted-foreground/60" />
          <div class="text-[13px] font-medium">No files yet</div>
          <div class="text-xs text-muted-foreground">Files the agent creates or edits in this {proj ? 'project' : 'chat'} will show up here.</div>
        </div>
      )}
      <div class="space-y-0.5">
        {tree.map((f) => (
          <div
            key={f.path}
            class={cn('flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent', !f.dir && PREVIEWABLE.test(f.name) && 'cursor-pointer')}
            style={{ paddingLeft: `${8 + f.depth * 16}px` }}
            title={!f.dir && PREVIEWABLE.test(f.name) ? 'Preview' : undefined}
            onClick={() => !f.dir && PREVIEWABLE.test(f.name) && id && openTab(id, { kind: 'file', id: f.path })}
          >
            {f.dir ? <Folder size={14} class="text-primary" /> : <FileText size={14} class="text-muted-foreground" />}
            <span class="flex-1 truncate">{f.name}</span>
            {badge.has(f.path) && <span class={cn('font-mono text-[11px]', badge.get(f.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(f.path)}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Live output of one job: fetched by offset, so a long log is read in pieces. */
function JobOutput({ id, running }: { id: string; running: boolean }) {
  const [text, setText] = useState('')
  const next = useRef(0)
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let dead = false
    next.current = 0
    setText('')
    const pull = async () => {
      const o = await api.jobs.output(id, next.current).catch(() => null)
      if (dead || !o) return
      next.current = o.next
      if (o.text) {
        setText((t) => (t + o.text).slice(-100_000))
        requestAnimationFrame(() => box.current && (box.current.scrollTop = box.current.scrollHeight))
      }
    }
    void pull()
    const t = running ? setInterval(pull, 800) : undefined
    return () => (void (dead = true), t && clearInterval(t))
  }, [id, running])
  return (
    <pre ref={box} class="enter-soft mx-2 mb-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-5 select-text">
      {text || (running ? 'Waiting for output…' : 'No output.')}
    </pre>
  )
}

function JobsTab() {
  const id = activeId.value
  const list = jobsOf(id)
  const [open, setOpen] = useState<string | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!runningJobs(id)) return
    const t = setInterval(() => tick((n) => n + 1), 1000) // runtimes count up
    return () => clearInterval(t)
  }, [id, jobs.value])
  return (
    <div class="scroll-y h-full p-3">
      {list.length === 0 && (
        <div class="flex h-full flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">No background tasks</div>
          <div class="text-xs text-muted-foreground">Long commands the agent starts, such as builds, tests and dev servers, show up here while they run.</div>
        </div>
      )}
      {list.map((j) => (
        <div key={j.id}>
          <div class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
            <button class="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(open === j.id ? null : j.id)}>
              <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', open === j.id && 'rotate-90')} />
              <span class={cn('size-2 shrink-0 rounded-full', j.status === 'running' ? 'animate-pulse bg-primary' : j.status === 'exited' ? 'bg-success' : j.status === 'killed' ? 'bg-muted-foreground' : 'bg-destructive')} />
              <span class="min-w-0 flex-1">
                <span class="block truncate">{j.name}</span>
                <span class="block truncate font-mono text-[11px] text-muted-foreground">{j.command}</span>
              </span>
            </button>
            <span class="shrink-0 text-[11px] text-muted-foreground">{j.status === 'running' ? elapsed(j.startedAt, null) : j.status === 'exited' ? `done · ${elapsed(j.startedAt, j.endedAt)}` : j.status === 'killed' ? 'stopped' : `exit ${j.exitCode ?? '?'}`}</span>
            {j.status === 'running' && (
              <Button variant="ghost" size="icon" class="size-6" title="Stop" aria-label="Stop job" onClick={() => void killJob(j.id)}>
                <Square size={11} fill="currentColor" />
              </Button>
            )}
          </div>
          {open === j.id && <JobOutput id={j.id} running={j.status === 'running'} />}
        </div>
      ))}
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

function SideChatsList({ parentId }: { parentId: string }) {
  const [items, setItems] = useState<SideChatInfo[]>([])
  const busy = ['running', 'approval'].includes(stateOf(parentId).status)
  useEffect(() => {
    let live = true
    void api.sideChats.list(parentId).then((rows) => {
      if (!live) return
      setItems(rows)
      for (const { thread } of rows) updateSideChatTitle(parentId, thread.id, thread.title)
    })
    return () => { live = false }
  }, [parentId, threads.value])
  return (
    <div class="flex h-full flex-col">
      <div class="flex items-center justify-between border-b px-4 py-3">
        <div>
          <div class="text-sm font-medium">Side chats</div>
          <div class="mt-0.5 text-xs text-muted-foreground">Separate follow-ups linked to this conversation</div>
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void createSideChat(parentId, { type: 'general', label: 'New side chat', quote: '' })}>
          <MessageSquarePlus size={13} /> New
        </Button>
      </div>
      <div class="scroll-y flex-1 p-3">
        {items.length === 0 ? (
          <div class="grid h-full place-items-center px-6 text-center">
            <div>
              <MessageSquarePlus size={20} class="mx-auto mb-2 text-muted-foreground" />
              <div class="text-sm font-medium">No side chats yet</div>
              <div class="mt-1 max-w-56 text-xs text-muted-foreground">Select text in the chat or a document and choose Side chat, or start a new one here.</div>
            </div>
          </div>
        ) : (
          <div class="space-y-1">
            {items.map(({ thread, source }) => (
              <div key={thread.id} class="group/side-chat flex items-stretch gap-1 rounded-lg border bg-card p-1 transition-colors hover:bg-accent">
                <button class="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 text-left" onClick={() => openTab(parentId, { kind: 'sideChat', id: thread.id, title: thread.title })}>
                  <MessageSquare size={14} class="mt-0.5 shrink-0 text-primary" />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-[13px] font-medium">{thread.title}</span>
                    <span class="mt-0.5 block truncate text-[11px] text-muted-foreground">From {source.label}</span>
                    {source.quote && <span class="mt-1 block line-clamp-2 text-xs text-muted-foreground">“{source.quote}”</span>}
                  </span>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Delete side chat"
                  title="Delete side chat"
                  class="self-center opacity-0 transition-opacity group-hover/side-chat:opacity-100 focus-visible:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation()
                    void removeThread(thread.id).then(() => forgetTab(parentId, `sideChat:${thread.id}`))
                  }}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function SideChatPane({ parentId, threadId }: { parentId: string; threadId: string }) {
  const [info, setInfo] = useState<SideChatInfo | null>(null)
  const [sourceLoaded, setSourceLoaded] = useState(false)
  const [draft, setDraft] = useState('')
  const { ref: scrollRef } = useStickToBottom<HTMLDivElement>()
  const st = stateOf(threadId)
  const row = info?.thread
  const source = info?.source
  useEffect(() => { void ensureLoaded(threadId) }, [threadId])
  useEffect(() => {
    let live = true
    void api.sideChats.list(parentId).then((rows) => {
      if (live) {
        const sideChat = rows.find((x) => x.thread.id === threadId) ?? null
        setInfo(sideChat)
        if (sideChat) updateSideChatTitle(parentId, threadId, sideChat.thread.title)
        setSourceLoaded(true)
      }
    }).catch(() => {
      if (live) setSourceLoaded(true)
    })
    return () => { live = false }
  }, [parentId, threadId, threads.value])
  const pendingAsk = [...st.blocks].reverse().find((b): b is Extract<Block, { kind: 'ask' }> => b.kind === 'ask' && b.status === 'pending')
  const busy = st.status === 'running' || st.status === 'approval'
  const thinking = shouldShowThinking(st)
  const submit = () => {
    const question = draft.trim()
    if (!question || busy) return
    const first = !st.blocks.some((b) => b.kind === 'user')
    const message = first && source?.quote ? withQuotes(question, [{ text: source.quote, from: source.label }]) : question
    setDraft('')
    void sendThreadMessage(threadId, message)
  }
  if (!sourceLoaded) return <div class="grid h-full place-items-center text-xs text-muted-foreground">Loading side chat…</div>
  if (!row) return <div class="grid h-full place-items-center text-xs text-muted-foreground">This side chat is no longer available.</div>
  return (
    <div class="flex h-full flex-col">
      {source && (
        <div class="shrink-0 border-b px-3 py-2.5">
          <div class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{source.label}</div>
          {source.quote && <div class="mt-1 line-clamp-3 border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">{source.quote}</div>}
        </div>
      )}
      <div ref={scrollRef} class="scroll-y min-h-0 flex-1">
        {st.blocks.length === 0 && !thinking ? (
          <div class="grid h-full place-items-center px-6 text-center">
            <div class="text-sm text-muted-foreground">Ask a question about this conversation.</div>
          </div>
        ) : (
          <div class="flex flex-col gap-3 px-3 py-4">
            {st.blocks.length > 0 && <Blocks st={st} status={st.status} threadId={threadId} />}
            {thinking && <ThinkingRow label={st.compacting ? 'Summarizing our conversation' : 'Thinking'} />}
          </div>
        )}
      </div>
      {pendingAsk && <div class="shrink-0 px-3"><AskPanel b={pendingAsk} threadId={threadId} /></div>}
      <div class="shrink-0 border-t p-2.5">
        <div class="flex items-end gap-2 rounded-lg border bg-background p-2 focus-within:ring-2 focus-within:ring-ring">
          <textarea
            rows={2}
            value={draft}
            placeholder={!sourceLoaded ? 'Loading side chat…' : busy ? 'Side chat is working…' : 'Ask a follow-up…'}
            disabled={busy || !sourceLoaded}
            class="max-h-36 min-h-10 flex-1 resize-none bg-transparent px-1 py-1 text-[13px] outline-none placeholder:text-muted-foreground disabled:opacity-60"
            onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit() }
            }}
          />
          {busy ? (
            <Button size="icon" variant="outline" title="Stop side chat" onClick={() => void stopThread(threadId)}><Square size={12} /></Button>
          ) : (
            <Button size="icon" disabled={!sourceLoaded || !draft.trim()} title="Send" onClick={submit}><ArrowRight size={14} /></Button>
          )}
        </div>
        <div class="mt-1 px-1 text-[11px] text-muted-foreground">Enter to send · Shift+Enter for a new line</div>
      </div>
    </div>
  )
}

const tabMeta = (t: Tab): { icon: typeof FileText; fallback: string } => {
  switch (t.kind) {
    case 'trace':
      return { icon: Users, fallback: 'Subagent' }
    case 'sideChats':
      return { icon: MessageSquare, fallback: 'Side chats' }
    case 'sideChat':
      return { icon: MessageSquare, fallback: 'Side chat' }
    case 'flow':
      return { icon: Workflow, fallback: 'Flow' }
    case 'a2ui':
      return { icon: LayoutGrid, fallback: 'Visual' }
    case 'html':
      return { icon: Monitor, fallback: 'Canvas' }
    case 'doc':
    case 'file':
      return { icon: FileText, fallback: 'Document' }
    case 'browser':
      return { icon: Globe, fallback: 'Browser' }
    case 'jobs':
      return { icon: ListTodo, fallback: 'Background tasks' }
    case 'files':
      return { icon: Files, fallback: 'Files' }
    default:
      return assertNever(t)
  }
}

/** The empty pane: the tabs you can open, mirroring the + menu. */
function EmptyState({ id }: { id: string }) {
  const lay = layoutOf(id)
  const row = 'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
  const head = 'px-2.5 pb-1 pt-2 text-[11px] font-medium text-muted-foreground'
  const all = [...docList.value].sort((a, b) => b.updatedAt - a.updatedAt)
  const items = (kind: 'doc' | 'flow' | 'a2ui' | 'html') =>
    all.filter((d) => d.kind === kind).map((d) => ({ t: { kind: kind, id: d.id } as Tab, icon: kind === 'flow' ? Workflow : kind === 'a2ui' ? LayoutGrid : kind === 'html' ? Monitor : FileText, label: d.title }))
  const groups = [
    { label: 'Documents', items: items('doc') },
    { label: 'Flows', items: items('flow') },
    { label: 'Visual artifacts', items: items('a2ui') },
    { label: 'Canvases', items: items('html') }
  ]
  return (
    <div class="enter-soft flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <div class="no-scrollbar max-h-full w-64 overflow-y-auto rounded-lg text-left">
        {groups.filter((g) => g.items.length > 0).map((g) => (
          <div key={g.label}>
            <div class={head}>{g.label}</div>
            {g.items.map((it) => (
              <button key={keyOf(it.t)} class={row} title={it.label} onClick={() => openTab(id, it.t)}>
                <it.icon size={14} class="shrink-0" />
                <span class="min-w-0 flex-1 truncate">{it.label}</span>
              </button>
            ))}
          </div>
        ))}
        <div class={head}>Open</div>
        <button class={row} onClick={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={14} class="shrink-0" />
          <span class="flex-1">New browser tab</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'files' })}>
          <Files size={14} class="shrink-0" />
          <span class="flex-1">Files</span>
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={14} class="shrink-0" />
          <span class="flex-1">Background tasks</span>
          {runningJobs(id) > 0 && <span class="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">{runningJobs(id)}</span>}
        </button>
        <button class={row} onClick={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={14} class="shrink-0" />
          <span class="flex-1">Side chats</span>
        </button>
        {lay.closed.length > 0 && (
          <>
            <div class={head}>Recently closed</div>
            {lay.closed.slice(0, 5).map((t) => (
              <button key={keyOf(t)} class={row} title={labelOf(t)} onClick={() => openTab(id, t)}>
                <Undo2 size={14} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{labelOf(t)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

/** A sub-agent's tab is named after the task it was given. */
const traceLabel = (callId: string): string => {
  const d = String(findTask(stateOf(activeId.value), callId)?.args.description ?? '').replace(/\s+/g, ' ').trim()
  return d ? `Subagent: ${d.length > 28 ? d.slice(0, 27) + '…' : d}` : 'Subagent'
}

const labelOf = (t: Tab): string => {
  switch (t.kind) {
    case 'trace':
      return traceLabel(t.id)
    case 'sideChats':
      return 'Side chats'
    case 'sideChat':
      return t.title ?? 'Side chat'
    case 'doc':
    case 'flow':
    case 'a2ui':
    case 'html':
      return docList.value.find((d) => d.id === t.id)?.title ?? tabMeta(t).fallback
    case 'file':
      return t.id.split('/').pop() ?? t.id
    case 'browser': {
      const live = browserInfo.value[t.id]
      return browserLabel({ ...t, ...(live ? { title: live.title || t.title, url: live.url || t.url } : {}) })
    }
    case 'jobs':
      return 'Background tasks'
    case 'files':
      return 'Files'
    default:
      return assertNever(t)
  }
}

/** The + menu: everything that exists (open or not) and what was closed recently. */
function OpenMenu({ id }: { id: string }) {
  const lay = layoutOf(id)
  const titleOf = labelOf
  const allArtifacts = [...docList.value].sort((a, b) => b.updatedAt - a.updatedAt)
  const docs = allArtifacts.filter((d) => d.kind === 'doc')
  const flows = allArtifacts.filter((d) => d.kind === 'flow')
  const a2uis = allArtifacts.filter((d) => d.kind === 'a2ui')
  const htmls = allArtifacts.filter((d) => d.kind === 'html')
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" class="no-drag shrink-0" title="Open a tab">
          <Plus size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent class="w-72">
        <MenuLabel>Documents</MenuLabel>
        {docs.length === 0 && <div class="px-2 py-1.5 text-xs text-muted-foreground">None yet. Ask Pengy to write one.</div>}
        {docs.map((d) => (
          <MenuItem key={d.id} onSelect={() => openTab(id, { kind: 'doc', id: d.id })}>
            <FileText size={13} class="shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{d.title}</span>
            <span class="shrink-0 text-[11px] text-muted-foreground">{when(d.updatedAt)}</span>
          </MenuItem>
        ))}
        {flows.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Flows</MenuLabel>
            {flows.map((f) => (
              <MenuItem key={f.id} onSelect={() => openTab(id, { kind: 'flow', id: f.id })}>
                <Workflow size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{f.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(f.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {a2uis.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Visual artifacts</MenuLabel>
            {a2uis.map((u) => (
              <MenuItem key={u.id} onSelect={() => openTab(id, { kind: 'a2ui', id: u.id })}>
                <LayoutGrid size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{u.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(u.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        {htmls.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Canvases</MenuLabel>
            {htmls.map((h) => (
              <MenuItem key={h.id} onSelect={() => openTab(id, { kind: 'html', id: h.id })}>
                <Monitor size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{h.title}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{when(h.updatedAt)}</span>
              </MenuItem>
            ))}
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => openTab(id, { kind: 'browser', id: `b_${Math.random().toString(16).slice(2, 8)}` })}>
          <Globe size={13} />
          <span class="flex-1">New browser tab</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'files' })}>
          <Files size={13} />
          <span class="flex-1">Files</span>
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'jobs' })}>
          <ListTodo size={13} />
          <span class="flex-1">Background tasks</span>
          {runningJobs(id) > 0 && <span class="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">{runningJobs(id)}</span>}
        </MenuItem>
        <MenuItem onSelect={() => openTab(id, { kind: 'sideChats' })}>
          <MessageSquare size={13} />
          <span class="flex-1">Side chats</span>
        </MenuItem>
        {lay.closed.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Recently closed</MenuLabel>
            {lay.closed.slice(0, 5).map((t) => (
              <MenuItem key={keyOf(t)} onSelect={() => openTab(id, t)}>
                <Undo2 size={13} class="shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{titleOf(t)}</span>
              </MenuItem>
            ))}
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

/** What the pane shows for the active tab. */
function TabBody({ tab, threadId, open, dark }: { tab: Tab; threadId: string | null; open: boolean; dark: boolean }) {
  switch (tab.kind) {
    case 'doc':
      return <ArtifactEditor key={tab.id} dark={dark} docId={tab.id} />
    case 'flow':
      return <FlowEditor key={tab.id} dark={dark} docId={tab.id} />
    case 'a2ui':
      return <A2UIEditor key={tab.id} docId={tab.id} />
    case 'html':
      return <HtmlPreview key={tab.id} docId={tab.id} />
    case 'browser':
      return <Browser key={tab.id} tab={tab} live={open} />
    case 'trace':
      return <TraceView key={tab.id} callId={tab.id} />
    case 'sideChats':
      return threadId ? <SideChatsList parentId={threadId} /> : null
    case 'sideChat':
      return threadId ? <SideChatPane key={tab.id} parentId={threadId} threadId={tab.id} /> : null
    case 'file':
      return <FilePreview key={tab.id} path={tab.id} />
    case 'files':
      return <FilesTab />
    case 'jobs':
      return <JobsTab />
    default:
      return assertNever(tab)
  }
}

export function RightPane({ open, dark }: { open: boolean; dark: boolean }) {
  const w = Math.min(paneW.value, paneMaxW())
  useDocSync()
  const id = activeId.value
  const lay = layoutOf(id)
  const active = lay.open.find((t) => keyOf(t) === lay.active) ?? null
  const strip = useRef<HTMLDivElement>(null)
  const close = (t: Tab) => {
    if (!id) return
    closeTab(id, keyOf(t))
    if (t.kind === 'browser') closeBrowserView(t.id)
  }
  const [ind, setInd] = useState({ x: 0, w: 0, ready: false })
  const titleOf = labelOf
  // A dot on a background tab while the agent is actively using it.
  const runningTools = stateOf(id).blocks.filter((b) => b.kind === 'tool' && b.state === 'running') as { name: string }[]
  const toolRunning = (prefix: string) => runningTools.some((x) => x.name.startsWith(prefix))
  const busy = (t: Tab): boolean => {
    switch (t.kind) {
      case 'flow':
        return toolRunning('flow_')
      case 'a2ui':
        return toolRunning('a2ui_')
      case 'html':
        return toolRunning('html_')
      case 'doc':
        return toolRunning('artifact_') || (stateOf(id).status === 'running' && (docList.value.find((d) => d.id === t.id)?.pending ?? 0) > 0)
      case 'browser':
        return !!browserInfo.value[t.id]?.busy
      case 'trace':
        return findTask(stateOf(id), t.id)?.state === 'running'
      case 'jobs':
        return runningJobs(id) > 0
      case 'files':
      case 'file':
      case 'sideChats':
      case 'sideChat':
        return runningTools.some((x) => ['write_file', 'edit_file', 'read_file', 'delete'].includes(x.name))
      default:
        return assertNever(t)
    }
  }

  useLayoutEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-key="${lay.active}"]`)
    if (el) {
      setInd({ x: el.offsetLeft, w: el.offsetWidth, ready: true })
      el.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' })
    } else setInd((i) => ({ ...i, w: 0 }))
  }, [lay.active, lay.open.length, docList.value, w])

  // Shift+Cmd+T brings back the last closed tab, like a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 't' && id && paneOpen.value) {
        e.preventDefault()
        reopenTab(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id])

  return (
    <div
      class={cn('relative shrink-0 border-l bg-card', !dragging.value && 'transition-[width,opacity,border-color] duration-[400ms] ease-[var(--ease)]')}
      style={{ width: open ? w : 0, opacity: open ? 1 : 0, borderLeftWidth: open ? 1 : 0 }}
    >
      {open && <ResizeHandle edge="left" onDrag={(x) => (paneW.value = clamp(vw.value - x, PANE.min, paneMaxW()))} onReset={() => (paneW.value = PANE.def)} />}
      <div class="h-full overflow-hidden">
        <div class="flex h-full flex-col" style={{ width: w }}>
          <div class="drag flex h-12 shrink-0 items-center gap-1 border-b px-3">
            <div ref={strip} role="tablist" class="no-drag no-scrollbar relative flex min-w-0 items-center gap-1 overflow-x-auto">
              <div
                class={cn('absolute left-0 top-0 h-8 rounded-md bg-accent', ind.ready ? 'transition-[transform,width] duration-300 ease-[var(--ease)]' : '')}
                style={{ width: ind.w, transform: `translateX(${ind.x}px)` }}
              />
              {lay.open.map((t) => {
                const k = keyOf(t)
                const Icon = tabMeta(t).icon
                const on = k === lay.active
                return (
                  <div
                    key={k}
                    role="tab"
                    aria-selected={on}
                    data-key={k}
                    tabIndex={0}
                    title={titleOf(t)}
                    class={cn('enter-soft group relative z-10 flex h-8 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-md pl-2.5 pr-1 text-[13px] transition-colors', on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground', t.kind !== 'files' && t.kind !== 'jobs' && 'max-w-[190px]')}
                    onClick={() => id && activateTab(id, k)}
                    onAuxClick={(e) => e.button === 1 && id && (e.preventDefault(), close(t))}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && id && activateTab(id, k)}
                  >
                    <Icon size={14} class="shrink-0" />
                    <span class="truncate">{titleOf(t)}</span>
                    <span class={cn('size-1.5 shrink-0 rounded-full bg-primary transition-all duration-300', busy(t) && (!on || t.kind === 'browser') ? 'scale-100 animate-pulse opacity-100' : 'w-0 scale-0 opacity-0')} />
                    <button
                      aria-label="Close tab"
                      class={cn('flex size-5 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-foreground/10', on ? 'opacity-70' : 'opacity-0 group-hover:opacity-70')}
                      onClick={(e) => {
                        e.stopPropagation()
                        close(t)
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
            {id && <OpenMenu id={id} />}
            {active?.kind === 'doc' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" class="relative" title="Comments" onClick={() => (commentsOpen.value = !commentsOpen.value)}>
                  <MessageSquare size={14} />
                  {openCount() > 0 && <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">{openCount()}</span>}
                </Button>
                <Button variant="ghost" size="icon" title="Version history" onClick={() => (historyOpen.value = !historyOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as Markdown" onClick={() => void downloadArtifact()}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'flow' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" onClick={() => (flowHistoryOpen.value = !flowHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as JSON" onClick={() => void downloadFlow(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'a2ui' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" onClick={() => (a2uiHistoryOpen.value = !a2uiHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download as JSON" onClick={() => void downloadA2UI(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
            {active?.kind === 'html' && (
              <div class="no-drag ml-auto flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="icon" title="Version history" onClick={() => (htmlHistoryOpen.value = !htmlHistoryOpen.value)}>
                  <History size={14} />
                </Button>
                <Button variant="ghost" size="icon" title="Download canvas" onClick={() => void downloadHtml(active.id)}>
                  <Download size={14} />
                </Button>
              </div>
            )}
          </div>
          <div class="min-h-0 flex-1">
            {active && <TabBody tab={active} threadId={id} open={open} dark={dark} />}
            {!active && id && <EmptyState id={id} />}
          </div>
        </div>
      </div>
    </div>
  )
}
