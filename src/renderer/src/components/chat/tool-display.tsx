import { ChevronDown, FileText, Globe, Loader2, Monitor, PanelRight, Sparkles, SquareTerminal, TriangleAlert, Users, Wrench } from 'lucide-preact'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { activityPeekItem, isItemLive, summarize, type GroupItem } from '@/groups'
import { activeId } from '@/state'
import { draftLabel } from '@/tool-drafts'
import type { Block } from '../../../../shared/transcript'
import { openTab, layoutOf } from '@/tabs'
import { setPane } from '@/layout'
import { cn } from '@/lib/utils'
import { FlowLinkCard } from '../FlowLinkCard'
import { A2UILinkCard } from '../A2UILinkCard'
import { HtmlLinkCard } from '../HtmlLinkCard'
import { AnimatedCheck, Collapse } from '../ui/motion'
import { ThoughtBlock } from './ThoughtBlock'
import { useElapsed } from './use-elapsed'
import { useCanAnimate, useEnter } from './enter'

// ---------- tool presentation ----------
export const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p

export const host = (u: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`).host
  } catch {
    return u
  }
}

/** A readable name from a bundle id: com.apple.TextEdit is TextEdit. */
export const appName = (bundleId: string) => humanize(bundleId.split('.').pop() ?? bundleId)

/** [done, while running] wording per tool. {x} is a short, human subject (a file, a site, a title) when the call has one. */
export const WORDS: Record<string, [string, string, ((a: (k: string) => string) => string)?]> = {
  bash: ['Ran a command', 'Running a command'],
  execute: ['Ran a command', 'Running a command'],
  read_file: ['Read {x}', 'Reading {x}', (a) => base(a('file_path') || a('path'))],
  write_file: ['Wrote {x}', 'Writing {x}', (a) => base(a('file_path') || a('path'))],
  edit_file: ['Edited {x}', 'Editing {x}', (a) => base(a('file_path') || a('path'))],
  delete: ['Deleted {x}', 'Deleting {x}', (a) => base(a('file_path') || a('path'))],
  ls: ['Listed files', 'Listing files'],
  glob: ['Searched for files', 'Searching for files'],
  grep: ['Searched in files', 'Searching in files'],
  task: ['Delegated a task', 'Delegating a task'],
  use_tools: ['Loaded more tools', 'Loading more tools'],
  computer_list: ['Checked the open apps', 'Checking the open apps'],
  computer_open_app: ['Opened {x}', 'Opening {x}', (a) => appName(a('app'))],
  computer_look: ['Looked at {x}', 'Looking at {x}', (a) => appName(a('app'))],
  computer_zoom: ['Zoomed in on {x}', 'Zooming in on {x}', (a) => appName(a('app'))],
  computer_click: ['Clicked in {x}', 'Clicking in {x}', (a) => appName(a('app'))],
  computer_drag: ['Dragged in {x}', 'Dragging in {x}', (a) => appName(a('app'))],
  computer_scroll: ['Scrolled {x}', 'Scrolling {x}', (a) => appName(a('app'))],
  computer_type: ['Typed into {x}', 'Typing into {x}', (a) => appName(a('app'))],
  computer_key: ['Pressed a key in {x}', 'Pressing a key in {x}', (a) => appName(a('app'))],
  computer_set_value: ['Filled in a field in {x}', 'Filling in a field in {x}', (a) => appName(a('app'))],
  browser_navigate: ['Opened {x}', 'Opening {x}', (a) => host(a('url'))],
  browser_snapshot: ['Looked at the page', 'Looking at the page'],
  browser_click: ['Clicked on the page', 'Clicking on the page'],
  browser_type: ['Typed into the page', 'Typing into the page'],
  browser_extract_text: ['Read the page', 'Reading the page'],
  browser_open_tab: ['Opened a new tab', 'Opening a new tab'],
  browser_list_tabs: ['Checked the open tabs', 'Checking the open tabs'],
  browser_close_tab: ['Closed a tab', 'Closing a tab'],
  browser_show: ['Showed a tab', 'Showing a tab'],
  browser_hide: ['Hid a tab', 'Hiding a tab'],
  artifact_create: ['Created “{x}”', 'Creating “{x}”', (a) => a('title')],
  flow_create: ['Drew flow “{x}”', 'Drawing flow “{x}”', (a) => a('title')],
  flow_update: ['Updated the flow', 'Updating the flow'],
  a2ui_create: ['Created visual “{x}”', 'Creating visual “{x}”', (a) => a('title')],
  a2ui_update: ['Updated the visual', 'Updating the visual'],
  show_image: ['Showed a picture', 'Showing a picture'],
  show_frame: ['Showed “{x}”', 'Showing “{x}”', (a) => a('title')],
  html_create: ['Created canvas “{x}”', 'Creating canvas “{x}”', (a) => a('title')],
  html_update: ['Updated the canvas', 'Updating the canvas'],
  office_create: ['Created “{x}”', 'Creating “{x}”', (a) => a('title')],
  office_outline: ['Looked at the file', 'Looking at the file'],
  office_read: ['Read part of the file', 'Reading part of the file'],
  office_find: ['Searched the file', 'Searching the file'],
  office_preview: ['Looked at the file', 'Looking at the file'],
  office_replace: ['Replaced text in the file', 'Replacing text in the file'],
  pptx_edit: ['Edited the deck', 'Editing the deck'],
  pptx_replace_slide: ['Redid a slide', 'Redoing a slide'],
  xlsx_write: ['Wrote cells', 'Writing cells'],
  artifact_section: ['Wrote “{x}”', 'Writing “{x}”', (a) => a('heading')],
  artifact_edit: ['Edited the document', 'Editing the document'],
  artifact_rename: ['Renamed an artifact', 'Renaming an artifact'],
  artifact_read: ['Read the document', 'Reading the document'],
  artifact_lint: ['Checked the document’s syntax', 'Checking the document’s syntax'],
  artifact_list: ['Checked the documents', 'Checking the documents'],
  artifact_comments: ['Read the comments', 'Reading the comments'],
  artifact_comment_reply: ['Replied to a comment', 'Replying to a comment'],
  artifact_comment_resolve: ['Resolved a comment', 'Resolving a comment'],
  huddle_hatch: ['Hatched an expert', 'Hatching experts'],
  huddle_experts: ['Checked the experts', 'Checking the experts'],
  artifact_comment_add: ['Commented on the document', 'Commenting on the document']
}

export const humanize = (name: string) => {
  const t = name.replace(/[_-]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Icon and plain-language label for a call. The raw payload is not part of it; it is shown on expand. */
export function toolMeta(name: string, args: Record<string, unknown>, running = false) {
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '')
  const icon = name === 'execute' || name === 'bash' || name === 'bash_start' ? <SquareTerminal size={14} /> : name.startsWith('browser_') ? <Globe size={14} /> : name.startsWith('computer_') ? <Monitor size={14} /> : name === 'task' ? <Users size={14} /> : ['read_file', 'write_file', 'edit_file', 'delete', 'ls', 'glob', 'grep'].includes(name) || name.startsWith('artifact_') ? <FileText size={14} /> : <Wrench size={14} />
  const w = WORDS[name]
  if (!w) return { icon, label: humanize(name) }
  const x = w[2]?.(str) ?? ''
  const text = w[running ? 1 : 0]
  return { icon, label: x ? text.replace('{x}', x) : text.replace(/ ?\{x\}/, '') }
}

/** "The agent wants to …": the action in the infinitive. */
export function wants(name: string, args: Record<string, unknown>) {
  const f = base(String(args.file_path ?? args.path ?? ''))
  if (name === 'execute' || name === 'bash') return 'run a command'
  if (name === 'bash_start') return 'start a background command'
  if (name === 'write_file') return `write ${f || 'a file'}`
  if (name === 'edit_file') return `edit ${f || 'a file'}`
  if (name === 'delete') return `delete ${f || 'a file'}`
  if (name === 'computer_list') return 'see which apps and windows are open'
  if (name.startsWith('computer_')) {
    const app = appName(String(args.app ?? 'an app'))
    const verb: Record<string, string> = { computer_open_app: 'open', computer_look: 'look at', computer_zoom: 'look at', computer_click: 'click in', computer_drag: 'drag in', computer_scroll: 'scroll', computer_type: 'type into', computer_key: 'press keys in', computer_set_value: 'fill in a field in' }
    return `${verb[name] ?? 'use'} ${app}`
  }
  return `use ${humanize(name).toLowerCase()}`
}

/** What went in: the command for a shell call, else the arguments as JSON (nothing if there are none). */
export function toolInput(name: string, args: Record<string, unknown>) {
  if ((name === 'execute' || name === 'bash' || name === 'bash_start') && typeof args.command === 'string') return args.command
  const long = Object.entries(args).filter(([, v]) => v !== undefined && v !== '')
  return long.length ? JSON.stringify(Object.fromEntries(long), null, 2) : ''
}

/** What a computer tool saw, small; a click makes it larger. */
function Screenshot({ src, label }: { src: string; label: string }) {
  const [large, setLarge] = useState(false)
  return (
    <button type="button" class="ml-[22px] mt-1 block" aria-label={large ? 'Make screenshot smaller' : 'Make screenshot larger'} aria-pressed={large} onClick={() => setLarge((v) => !v)}>
      <img src={src} alt={label} class={cn('rounded-md border object-contain', large ? 'max-h-[32rem]' : 'max-h-32')} />
    </button>
  )
}

/** A delegation to a sub-agent: one line in the conversation. Clicking it opens what the sub-agent did, in the right pane. */
export function DelegationRow({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  const running = b.state === 'running' || b.state === 'waiting'
  const thread = threadId ?? activeId.value
  const canOpen = !threadId || threadId === activeId.value
  const open = () => {
    if (!thread) return
    openTab(thread, { kind: 'trace', id: b.callId })
    setPane(thread, true)
  }
  const on = !!thread && layoutOf(thread).active === `trace:${b.callId}`
  const canAnimate = useCanAnimate(b.id)
  return (
    <div class={canAnimate ? 'enter' : ''}>
      <button
        class={cn('activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:text-foreground', on ? 'text-foreground' : 'text-muted-foreground')}
        title={String(b.args.description ?? '') || undefined}
        disabled={!canOpen}
        onClick={open}
      >
        <span class="activity-icon shrink-0 opacity-70">
          <Users size={14} />
        </span>
        <span class="min-w-0 flex-1 truncate">{running ? 'Delegating a task to subagent' : 'Delegated a task to subagent'}</span>
        {b.state === 'done' && <AnimatedCheck animate={canAnimate} class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="shrink-0 animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        <PanelRight size={12} class="shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
      </button>
    </div>
  )
}

function parseArtifactCard(b: Extract<Block, { kind: 'tool' }>, names: string[]) {
  if (!names.includes(b.name) || b.state !== 'done' || !b.output) return null
  const idMatch = b.output.match(/#(\d+)/)
  if (!idMatch) return null
  const titleMatch = b.output.match(/"([^"]+)"/)
  const title = titleMatch?.[1] ?? (typeof b.args.title === 'string' ? b.args.title : undefined)
  return { id: Number(idMatch[1]), title }
}

const FLOW_TOOLS = ['flow_create', 'flow_update']
const A2UI_TOOLS = ['a2ui_create', 'a2ui_update']
const HTML_TOOLS = ['html_create', 'html_update']

export function ToolCard({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  if (b.name === 'task') return <DelegationRow b={b} threadId={threadId} />
  const running = b.state === 'running' || b.state === 'waiting'
  const m = useMemo(() => toolMeta(b.name, b.args, running), [b.name, b.args, running])
  const [chosen, setOpen] = useState<boolean | null>(null)
  const open = chosen ?? false
  const input = useMemo(() => toolInput(b.name, b.args), [b.name, b.args])
  const shell = b.name === 'bash' || b.name === 'bash_start' || b.name === 'execute'
  // A command's end is what matters (the error, the summary), so a long output keeps its tail; anything else keeps its start.
  const output = useMemo(() => {
    if (!b.output) return ''
    let raw = b.output.length <= 2000 ? b.output : shell ? '… earlier output hidden\n' + b.output.slice(-4000) : b.output.slice(0, 2000) + '\n… (truncated)'
    if (shell && input && raw.startsWith(`$ ${input}\n`)) raw = raw.slice(input.length + 3)
    return raw
  }, [b.output, shell, input])
  const hasBody = !!(input || output)
  const { flowCard, a2uiCard, htmlCard } = useMemo(
    () => ({
      flowCard: parseArtifactCard(b, FLOW_TOOLS),
      a2uiCard: parseArtifactCard(b, A2UI_TOOLS),
      htmlCard: parseArtifactCard(b, HTML_TOOLS)
    }),
    [b.name, b.state, b.output, b.args.title]
  )
  const canAnimate = useCanAnimate(b.id)
  return (
    <div class={cn(canAnimate && 'enter', b.sub && 'ml-5')}>
      <button
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => hasBody && setOpen(!open)}
      >
        <span class="activity-icon shrink-0 opacity-70">{m.icon}</span>
        <span class="min-w-0 flex-1 truncate">{m.label}</span>
        {b.state === 'done' && <AnimatedCheck animate={canAnimate} class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="shrink-0 animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        {hasBody && <ChevronDown size={12} class={cn('shrink-0 opacity-0 transition-all duration-300 ease-[var(--ease)] group-hover:opacity-70', !open && '-rotate-90')} />}
      </button>
      {flowCard && <FlowLinkCard flowId={flowCard.id} title={flowCard.title} className="mt-1.5" />}
      {a2uiCard && <A2UILinkCard a2uiId={a2uiCard.id} title={a2uiCard.title} className="mt-1.5" />}
      {htmlCard && <HtmlLinkCard htmlId={htmlCard.id} title={htmlCard.title} className="mt-1.5" />}
      {b.image && <Screenshot src={b.image} label={m.label} />}
      <Collapse open={open && hasBody}>
        {shell ? (
          <div class="ml-[11px] mt-1.5 select-text overflow-auto rounded-md border border-highlight/10 bg-terminal px-3.5 py-2.5 font-mono text-xs leading-5 text-terminal-foreground shadow-card">
            {input && (
              <pre class="whitespace-pre-wrap text-terminal-strong">
                <span class="select-none text-terminal-prompt">$ </span>
                {input}
              </pre>
            )}
            {output && <pre class="mt-1.5 whitespace-pre-wrap text-terminal-muted">{output}</pre>}
          </div>
        ) : (
          <div class="ml-[11px] mt-0.5 flex select-text flex-col gap-2 overflow-auto border-l pl-3 font-mono text-xs text-muted-foreground">
            {input && <pre class="whitespace-pre-wrap">{input}</pre>}
            {output && <pre class="whitespace-pre-wrap border-t border-dashed pt-2">{output}</pre>}
          </div>
        )}
      </Collapse>
    </div>
  )
}

/** Holds a value steady for at least `minIntervalMs` so fade-in transitions finish before the next text swap. */
function useSettledText(value: string | undefined, minIntervalMs = 280): string | undefined {
  const [shown, setShown] = useState(value)
  const lastAt = useRef(0)
  useEffect(() => {
    if (value === undefined) {
      setShown(undefined)
      lastAt.current = 0
      return
    }
    if (value === shown) return
    const elapsed = Date.now() - lastAt.current
    if (elapsed >= minIntervalMs) {
      lastAt.current = Date.now()
      setShown(value)
      return
    }
    const t = setTimeout(() => {
      lastAt.current = Date.now()
      setShown(value)
    }, minIntervalMs - elapsed)
    return () => clearTimeout(t)
  }, [value, shown, minIntervalMs])
  return shown
}

/** Uninterrupted thoughts and tool calls folded into one expandable line. Collapsed by default; user can toggle. */
export function ActivityGroup({ items, active = false, threadId }: { items: GroupItem[]; active?: boolean; threadId?: string }) {
  const { live, current, peekItem, hasTools, failed, summary } = useMemo(() => {
    let cur: GroupItem | undefined
    let tools = false
    let err = false
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (!cur && isItemLive(it)) cur = it
      if (it.kind === 'tool') {
        tools = true
        if (it.state === 'error') err = true
      }
    }
    return { live: !!cur, current: cur, peekItem: activityPeekItem(items), hasTools: tools, failed: err, summary: summarize(items) }
  }, [items])
  const stayOpen = live || active
  // While the computer is in use, the newest look stays in view even with the list closed.
  const latest = stayOpen ? [...items].reverse().find((i) => i.kind === 'tool' && !!i.image) : undefined
  const [open, setOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ top: false, bottom: false })
  const updateFade = () => {
    const el = listRef.current
    if (!el) return
    setFade({ top: el.scrollTop > 2, bottom: el.scrollHeight - el.scrollTop - el.clientHeight > 2 })
  }
  useEffect(() => {
    if (!open) return
    const el = listRef.current
    if (!el) return
    if (stayOpen) el.scrollTop = el.scrollHeight
    updateFade()
    const ro = new ResizeObserver(updateFade)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, items.length, stayOpen])
  const thoughtSecs = useElapsed(current?.kind === 'thought' ? current.startedAt : undefined, current?.kind === 'thought' && current.streaming)
  const working = live || active
  const liveThought = live && current?.kind === 'thought' ? current : undefined
  const rawThoughtLabel = working ? (liveThought ? 'Thinking' : 'Working on it') : undefined
  // A long tool call has no block until it is whole. While the model streams it, the draft is what the group is doing, so it takes the peek instead of the last finished action.
  const draft = active && threadId ? draftLabel(threadId) : null
  const rawActionPeek = draft ?? (working && peekItem ? (peekItem.kind === 'thought' ? 'Thinking' : toolMeta(peekItem.name, peekItem.args, peekItem.state === 'running' || peekItem.state === 'waiting').label) : undefined)
  const liveThoughtLabel = useSettledText(rawThoughtLabel)
  const actionPeek = useSettledText(rawActionPeek)
  const liveThoughtMeta = liveThought && thoughtSecs >= 1 ? `${thoughtSecs}s` : undefined
  const peekWrapRef = useRef<HTMLSpanElement>(null)
  const prevPeekLeft = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = peekWrapRef.current
    if (!el) {
      prevPeekLeft.current = null
      return
    }
    const nextLeft = el.getBoundingClientRect().left
    const prev = prevPeekLeft.current
    prevPeekLeft.current = nextLeft
    if (prev === null) return
    const dx = prev - nextLeft
    if (Math.abs(dx) < 1) return
    el.style.transition = 'none'
    el.style.transform = `translateX(${dx}px)`
    void el.offsetWidth
    el.style.transition = 'transform 240ms var(--ease)'
    el.style.transform = ''
  }, [liveThoughtLabel, actionPeek])
  return (
    <div class={useEnter(items[0].id)}>
      <button
        type="button"
        aria-expanded={open}
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => setOpen((o) => !o)}
      >
        <span class="activity-icon shrink-0 opacity-70">{working ? <Loader2 size={14} class="animate-spin text-primary" /> : hasTools ? <Wrench size={14} /> : <Sparkles size={14} />}</span>
        <span class="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden">
          {liveThoughtLabel ? (
            <>
              <span key={liveThoughtLabel} class="ticker-in shimmer shrink-0 truncate font-medium">{liveThoughtLabel}</span>
              {actionPeek && (
                <span ref={peekWrapRef} class="min-w-0 flex-1 overflow-hidden">
                  <span key={actionPeek} class="ticker-in block truncate text-muted-foreground/70">{actionPeek}</span>
                </span>
              )}
            </>
          ) : (
            <span key={summary} class={cn(useEnter(items[0].id, 'ticker-in'), 'truncate')}>{summary}</span>
          )}
        </span>
        {liveThoughtMeta && <span class="shrink-0 text-xs tabular-nums text-muted-foreground/70">{liveThoughtMeta}</span>}
        {!working && failed && <TriangleAlert size={13} class="text-danger" />}
        <ChevronDown size={12} class={cn('shrink-0 transition-transform duration-300 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      {!open && latest?.kind === 'tool' && latest.image && <Screenshot src={latest.image} label={toolMeta(latest.name, latest.args).label} />}
      <Collapse open={open}>
        <div class="relative ml-[11px] mt-0.5 border-l">
          <div ref={listRef} onScroll={updateFade} class="activity-nested scroll-y flex max-h-96 flex-col pl-2">
            {items.map((it) =>
              it.kind === 'thought' ? (
                <ThoughtBlock key={it.id} b={it} />
              ) : (
                <ToolCard key={it.id} b={it} threadId={threadId} />
              )
            )}
          </div>
          {fade.top && <div class="pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-background to-transparent" />}
          {fade.bottom && <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent" />}
        </div>
      </Collapse>
    </div>
  )
}
