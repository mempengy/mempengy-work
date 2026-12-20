import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ChevronDown,
  FileText,
  Folder,
  GitFork,
  Globe,
  ListChecks,
  ListPlus,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  PanelLeft,
  PanelRight,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  SquareTerminal,
  TriangleAlert,
  Users,
  Wrench,
  Circle,
  CircleDot,
  Quote as QuoteIcon,
  X
} from 'lucide-preact'
import { createContext, type ComponentChildren } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import { PROVIDERS } from '../../../shared/ipc'
import { PERMISSION_MODES, type Decision } from '../../../shared/events'
import { groupBlocks, summarize } from '@/groups'
import { addFiles, pending, releasePending, removePending, sizeLabel, thumbOf, type Attachment } from '@/attachments'
import { addQuote, clearQuotes, quotes, removeQuote, splitQuotes, withQuotes } from '@/quotes'
import { answerQuestions, answerThreadQuestions, clearQueued, decide, decideThread, createSideChat, forkThread, queueMessage, queueOf, resumeQueue, rewindTo, sendMessage, stateOf, states, stopRun, unqueue } from '@/agent'
import { activeId, activeProject, activeWorkspaceId, baseName, draftText, invoke, moveThread, notice, providerLabel, selectThread, setDraftProject, setDraftText, settings, settingsOpen, settingsTab, threads, updateSettings, workspaceTree } from '@/state'
import { pendingApproval, shouldShowThinking, thoughtSummary, type Block, type Request, type Status, type TState } from '@/transcript'
import { openTab, layoutOf } from '@/tabs'
import { setPane } from '@/layout'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { FadeText, Markdown } from './Markdown'
import { A2UISurfaceView } from './A2UISurfaceView'
import { FlowLinkCard } from './FlowLinkCard'
import { A2UILinkCard } from './A2UILinkCard'
import { HtmlLinkCard } from './HtmlLinkCard'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'
import { ModelSelect } from './ModelSelect'
import { Tip } from './ui/tooltip'
import { AnimatedCheck, Caret, Collapse, Dots, useStickToBottom } from './ui/motion'

// ---------- tool presentation ----------
const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p
const host = (u: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`).host
  } catch {
    return u
  }
}

/** [done, while running] wording per tool. {x} is a short, human subject (a file, a site, a title) when the call has one. */
const WORDS: Record<string, [string, string, ((a: (k: string) => string) => string)?]> = {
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
  html_create: ['Created canvas “{x}”', 'Creating canvas “{x}”', (a) => a('title')],
  html_update: ['Updated the canvas', 'Updating the canvas'],
  artifact_section: ['Wrote “{x}”', 'Writing “{x}”', (a) => a('heading')],
  artifact_edit: ['Edited the document', 'Editing the document'],
  artifact_read: ['Read the document', 'Reading the document'],
  artifact_list: ['Checked the documents', 'Checking the documents'],
  artifact_comments: ['Read the comments', 'Reading the comments'],
  artifact_comment_reply: ['Replied to a comment', 'Replying to a comment'],
  artifact_comment_resolve: ['Resolved a comment', 'Resolving a comment'],
  artifact_comment_add: ['Commented on the document', 'Commenting on the document']
}

const humanize = (name: string) => {
  const t = name.replace(/[_-]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Icon and plain-language label for a call. The raw payload is not part of it; it is shown on expand. */
function toolMeta(name: string, args: Record<string, unknown>, running = false) {
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '')
  const icon = name === 'execute' || name === 'bash' || name === 'bash_start' ? <SquareTerminal size={14} /> : name.startsWith('browser_') ? <Globe size={14} /> : name === 'task' ? <Users size={14} /> : ['read_file', 'write_file', 'edit_file', 'delete', 'ls', 'glob', 'grep'].includes(name) || name.startsWith('artifact_') ? <FileText size={14} /> : <Wrench size={14} />
  const w = WORDS[name]
  if (!w) return { icon, label: humanize(name) }
  const x = w[2]?.(str) ?? ''
  const text = w[running ? 1 : 0]
  return { icon, label: x ? text.replace('{x}', x) : text.replace(/ ?\{x\}/, '') }
}

/** "The agent wants to …": the action in the infinitive. */
function wants(name: string, args: Record<string, unknown>) {
  const f = base(String(args.file_path ?? args.path ?? ''))
  if (name === 'execute' || name === 'bash') return 'run a command'
  if (name === 'bash_start') return 'start a background command'
  if (name === 'write_file') return `write ${f || 'a file'}`
  if (name === 'edit_file') return `edit ${f || 'a file'}`
  if (name === 'delete') return `delete ${f || 'a file'}`
  return `use ${humanize(name).toLowerCase()}`
}

/** What went in: the command for a shell call, else the arguments as JSON (nothing if there are none). */
function toolInput(name: string, args: Record<string, unknown>) {
  if ((name === 'execute' || name === 'bash' || name === 'bash_start') && typeof args.command === 'string') return args.command
  const long = Object.entries(args).filter(([, v]) => v !== undefined && v !== '')
  return long.length ? JSON.stringify(Object.fromEntries(long), null, 2) : ''
}

// ---------- blocks ----------
/**
 * Blocks with an id at or below this were already on screen when the chat was opened. They appear at once; only blocks that
 * arrive afterwards fade in, so switching chats looks the same every time.
 */
export const Calm = createContext(0)
const useEnter = (id: number, cls = 'enter') => (useContext(Calm) >= id ? '' : cls)

function Thumb({ id, name, class: cls }: { id: string; name: string; class?: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => void thumbOf(id).then(setSrc), [id])
  return src ? <img src={src} alt={name} class={cn('object-cover', cls)} draggable={false} /> : <div class={cn('animate-pulse bg-muted', cls)} />
}

function AttachChip({ a, preview, onRemove }: { a: Attachment; preview?: string; onRemove?: () => void }) {
  return (
    <div class="enter-soft flex max-w-56 items-center gap-2 rounded-lg border bg-card py-1 pl-1 pr-2 text-xs">
      {a.kind === 'image' ? (preview ? <img src={preview} alt="" class="size-8 rounded-md object-cover" /> : <Thumb id={a.id} name={a.name} class="size-8 rounded-md" />) : <div class="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><FileText size={15} /></div>}
      <div class="min-w-0 flex-1">
        <div class="truncate font-medium" title={a.name}>{a.name}</div>
        <div class="text-[10.5px] text-muted-foreground">{sizeLabel(a.size)}</div>
      </div>
      {onRemove && (
        <button class="grid size-5 shrink-0 place-items-center rounded hover:bg-accent" aria-label={`Remove ${a.name}`} onClick={onRemove}>
          <X size={12} />
        </button>
      )}
    </div>
  )
}

function UserMsg({ id, text, attachments, onRewind, onFork, busy, sideChatIndex }: { id: number; text: string; attachments?: Attachment[]; onRewind?: () => void; onFork?: () => void; busy?: boolean; sideChatIndex: number }) {
  const { quotes: qs, question } = splitQuotes(text)
  return (
    <div data-side-chat-index={sideChatIndex} data-side-chat-label={`User message ${sideChatIndex + 1}`} class={cn(useEnter(id), 'group/msg ml-auto flex max-w-[80%] flex-col items-end gap-1.5')}>
      {attachments && attachments.length > 0 && (
        <div class="flex flex-wrap justify-end gap-1.5">
          {attachments.map((a) => (a.kind === 'image' ? <Thumb key={a.id} id={a.id} name={a.name} class="max-h-40 max-w-64 rounded-xl border" /> : <AttachChip key={a.id} a={a} />))}
        </div>
      )}
      {qs.map((q, i) => (
        <div key={i} class="max-w-full rounded-lg border-l-2 border-primary/50 bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
          {q.from && <div class="mb-0.5 text-[10px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
          <div class="line-clamp-4 select-text whitespace-pre-wrap">{q.text}</div>
        </div>
      ))}
      {question && <div class="select-text whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent px-3.5 py-2.5 leading-relaxed">{question}</div>}
      {(onRewind || onFork) && (
        <div class="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
          {onRewind && (
            <Tip label="Rewind & edit">
              <button
                type="button"
                disabled={busy}
                aria-label="Rewind and edit"
                class="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                onClick={onRewind}
              >
                <RotateCcw size={11} /> Rewind
              </button>
            </Tip>
          )}
          {onFork && (
            <Tip label="Fork & edit from here">
              <button
                type="button"
                disabled={busy}
                aria-label="Fork and edit from here"
                class="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                onClick={onFork}
              >
                <GitFork size={11} /> Fork
              </button>
            </Tip>
          )}
        </div>
      )}
    </div>
  )
}

/** A "Quote" button that appears over a text selection inside `root`; it adds the passage to the next message. */
function QuoteOnSelect({ root, onAdd }: { root: { current: HTMLElement | null }; onAdd: () => void }) {
  const [pos, setPos] = useState<{ x: number; y: number; text: string; userIndex?: number; label: string } | null>(null)
  const parentBusy = ['running', 'approval'].includes(stateOf(activeId.value).status)
  useEffect(() => {
    const read = () => {
      const s = window.getSelection()
      const el = root.current
      if (!s || s.isCollapsed || !el || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return setPos(null)
      const text = s.toString().trim()
      if (!text) return setPos(null)
      const node = s.anchorNode?.nodeType === Node.ELEMENT_NODE ? s.anchorNode as Element : s.anchorNode?.parentElement
      const source = node?.closest<HTMLElement>('[data-side-chat-index]')
      const r = s.getRangeAt(0).getBoundingClientRect()
      setPos({ x: Math.min(Math.max(r.left + r.width / 2, 60), window.innerWidth - 60), y: Math.min(Math.max(r.bottom + 8, 56), window.innerHeight - 56), text, userIndex: source?.dataset.sideChatIndex ? Number(source.dataset.sideChatIndex) : undefined, label: source?.dataset.sideChatLabel || 'Chat history' })
    }
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [])
  if (!pos) return null
  return (
    <div
      class="enter-soft fixed z-40 flex items-center gap-1 rounded-lg border bg-popover px-1.5 py-1.5 text-xs font-medium shadow-lg"
      style={{ left: pos.x, top: pos.y, transform: 'translateX(-50%)' }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button class="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent" onClick={() => {
        addQuote(pos.text)
        window.getSelection()?.removeAllRanges()
        setPos(null)
        onAdd()
      }}>
        <QuoteIcon size={13} /> Quote
      </button>
      <span class="mx-0.5 h-4 w-px bg-border" />
      <button disabled={parentBusy} title={parentBusy ? 'Wait for the main chat to finish first' : 'Start a side chat from this passage'} class="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent disabled:opacity-40" onClick={() => {
        const id = activeId.value
        if (id) void createSideChat(id, { type: 'chat', label: pos.label, quote: pos.text }, pos.userIndex)
        window.getSelection()?.removeAllRanges()
        setPos(null)
      }}>
        <MessageSquarePlus size={13} /> Side chat
      </button>
    </div>
  )
}

function TextBlock({ b, sideChatIndex }: { b: Extract<Block, { kind: 'text' }>; sideChatIndex?: number }) {
  return (
    <div class={useEnter(b.id)} data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`}>
      <Markdown text={b.text} streaming={b.streaming} />
    </div>
  )
}

/** A delegation to a sub-agent: one line in the conversation. Clicking it opens what the sub-agent did, in the right pane. */
function DelegationRow({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  const running = b.state === 'running' || b.state === 'waiting'
  const thread = threadId ?? activeId.value
  const canOpen = !threadId || threadId === activeId.value
  const open = () => {
    if (!thread) return
    openTab(thread, { k: 'trace', id: b.callId })
    setPane(thread, true)
  }
  const on = !!thread && layoutOf(thread).active === `trace:${b.callId}`
  return (
    <div class={useEnter(b.id)}>
      <button
        class={cn('group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] transition-colors hover:text-foreground', on ? 'text-foreground' : 'text-muted-foreground')}
        title={String(b.args.description ?? '') || undefined}
        disabled={!canOpen}
        onClick={open}
      >
        <span class="shrink-0 opacity-70">
          <Users size={14} />
        </span>
        <span class="min-w-0 flex-1 truncate">{running ? 'Delegating a task to subagent' : 'Delegated a task to subagent'}</span>
        {b.state === 'done' && <AnimatedCheck class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        <PanelRight size={12} class="shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
      </button>
    </div>
  )
}

function ToolCard({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  if (b.name === 'task') return <DelegationRow b={b} threadId={threadId} />
  const running = b.state === 'running' || b.state === 'waiting'
  const m = toolMeta(b.name, b.args, running)
  const [open, setOpen] = useState(false)
  const input = toolInput(b.name, b.args)
  const output = b.output ? (b.output.length > 2000 ? b.output.slice(0, 2000) + '\n… (truncated)' : b.output) : ''
  const hasBody = !!(input || output)
  const parseArtifactCard = (names: string[]) => {
    if (!names.includes(b.name) || b.state !== 'done' || !b.output) return null
    const idMatch = b.output.match(/#(\d+)/)
    if (!idMatch) return null
    const titleMatch = b.output.match(/"([^"]+)"/)
    const title = titleMatch?.[1] ?? (typeof b.args.title === 'string' ? b.args.title : undefined)
    return { id: Number(idMatch[1]), title }
  }
  const flowCard = parseArtifactCard(['flow_create', 'flow_update'])
  const a2uiCard = parseArtifactCard(['a2ui_create', 'a2ui_update'])
  const htmlCard = parseArtifactCard(['html_create', 'html_update'])
  return (
    <div class={cn(useEnter(b.id), b.sub && 'ml-5')}>
      <button
        class="group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => hasBody && setOpen((o) => !o)}
      >
        <span class="shrink-0 opacity-70">{m.icon}</span>
        <span class="min-w-0 flex-1 truncate">{m.label}</span>
        {b.state === 'done' && <AnimatedCheck class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        {hasBody && <ChevronDown size={12} class={cn('shrink-0 opacity-0 transition-all duration-300 ease-[var(--ease)] group-hover:opacity-70', !open && '-rotate-90')} />}
      </button>
      {flowCard && <FlowLinkCard flowId={flowCard.id} title={flowCard.title} className="mt-1.5" />}
      {a2uiCard && <A2UILinkCard a2uiId={a2uiCard.id} title={a2uiCard.title} className="mt-1.5" />}
      {htmlCard && <HtmlLinkCard htmlId={htmlCard.id} title={htmlCard.title} className="mt-1.5" />}
      <Collapse open={open && hasBody}>
        <div class="ml-[11px] mt-0.5 flex max-h-72 select-text flex-col gap-2 overflow-auto border-l pl-3 font-mono text-xs text-muted-foreground">
          {input && <pre class="whitespace-pre-wrap">{input}</pre>}
          {output && <pre class="whitespace-pre-wrap border-t border-dashed pt-2">{output}</pre>}
        </div>
      </Collapse>
    </div>
  )
}

/** Several tool calls in a row, folded into one line. Open while it is live; the user can toggle it. */
function ToolGroup({ tools, threadId }: { tools: Extract<Block, { kind: 'tool' }>[]; threadId?: string }) {
  const live = tools.some((t) => t.state === 'running' || t.state === 'waiting')
  const [open, setOpen] = useState(live)
  const touched = useRef(false)
  useEffect(() => {
    if (!touched.current) setOpen(live)
  }, [live])
  const current = [...tools].reverse().find((t) => t.state === 'running' || t.state === 'waiting')
  const m = current ? toolMeta(current.name, current.args, true) : null
  const failed = tools.some((t) => t.state === 'error')
  return (
    <div class={useEnter(tools[0].id)}>
      <button
        class="group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => {
          touched.current = true
          setOpen((o) => !o)
        }}
      >
        <span class="shrink-0 opacity-70">{live ? <Loader2 size={14} class="animate-spin text-primary" /> : <Wrench size={14} />}</span>
        <span class="min-w-0 flex-1 truncate">
          {live && m ? (
            m.label
          ) : (
            summarize(tools)
          )}
        </span>
        {!live && failed && <TriangleAlert size={13} class="text-danger" />}
        <ChevronDown size={12} class={cn('shrink-0 transition-transform duration-300 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      <Collapse open={open}>
        <div class="ml-[11px] mt-0.5 flex flex-col border-l pl-2">
          {tools.map((t) => (
            <ToolCard key={t.id} b={t} threadId={threadId} />
          ))}
        </div>
      </Collapse>
    </div>
  )
}

/** The blocks of a transcript, folded and drawn. The same view serves the conversation and a sub-agent's read-only trace. */
export function Blocks({ st, status, onRewind, onFork, threadId }: { st: TState; status: Status; onRewind?: (userIndex: number) => void; onFork?: (userIndex: number, text: string) => void; threadId?: string }) {
  const lastPlanId = [...st.blocks].reverse().find((b) => b.kind === 'plan')?.id
  const busy = status === 'running' || status === 'approval'
  const userTotal = st.blocks.filter((b) => b.kind === 'user').length
  let userIdx = -1
  return (
    <>
      {groupBlocks(st.blocks).map((it) => {
        const sideChatIndex = userIdx >= 0 && userIdx < userTotal - 1 ? userIdx + 1 : undefined
        const sideChatLabel = sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`
        if (it.kind === 'group') return <div key={it.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}><ToolGroup tools={it.tools} threadId={threadId} /></div>
        const b = it.b
        if (b.kind === 'user') {
          const idx = ++userIdx
          return <UserMsg key={b.id} id={b.id} text={b.text} attachments={b.attachments} busy={busy} sideChatIndex={idx} onRewind={onRewind ? () => onRewind(idx) : undefined} onFork={onFork ? () => onFork(idx, b.text) : undefined} />
        }
        const content = b.kind === 'text' ? <TextBlock b={b} sideChatIndex={sideChatIndex} /> : b.kind === 'model_change' ? <ModelChange b={b} /> : b.kind === 'tool' ? <ToolCard b={b} threadId={threadId} /> : b.kind === 'plan' ? <PlanCard b={b} live={b.id === lastPlanId && (status === 'running' || status === 'approval')} stopped={b.id === lastPlanId && (status === 'stopped' || status === 'error')} /> : b.kind === 'approval' ? <ApprovalCard b={b} threadId={threadId} /> : b.kind === 'thought' ? <ThoughtBlock b={b} /> : b.kind === 'a2ui' ? <A2UISurfaceView code={b.surface} className="overflow-auto rounded-lg border bg-card p-4" /> : b.kind === 'compacted' ? <CompactNote b={b} /> : b.kind === 'ask' ? <AskSummary b={b} /> : <ErrorCard id={b.id} message={b.message} />
        return <div key={b.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}>{content}</div>
      })}
    </>
  )
}

function modelName(id: string) {
  const i = id.indexOf(':')
  return i < 0 ? id : `${providerLabel(id.slice(0, i))} · ${id.slice(i + 1)}`
}

function ModelChange({ b }: { b: Extract<Block, { kind: 'model_change' }> }) {
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'flex items-center gap-2 py-1 text-[11px] text-muted-foreground')} role="note">
      <span class="h-px flex-1 bg-border" />
      <span class="flex items-center gap-1.5 text-center">
        <Sparkles size={12} class="shrink-0" />
        <span>Model changed from <span class="font-medium text-foreground">{modelName(b.from)}</span> to <span class="font-medium text-foreground">{modelName(b.to)}</span></span>
      </span>
      <span class="h-px flex-1 bg-border" />
    </div>
  )
}

/** `live`: the agent is still working on this plan. Otherwise nothing animates, and if the run was stopped the plan says so. */
function PlanCard({ b, live, stopped }: { b: Extract<Block, { kind: 'plan' }>; live: boolean; stopped: boolean }) {
  const done = b.todos.filter((t) => t.status === 'completed').length
  const halted = !live && done < b.todos.length
  return (
    <div class={cn(useEnter(b.id), 'rounded-lg border bg-card p-3')}>
      <div class="mb-2.5 flex items-center gap-2">
        <ListChecks size={14} class="text-primary" />
        <span class="font-medium">Plan</span>
        <span class="text-xs tabular-nums text-muted-foreground">
          {done} of {b.todos.length}
        </span>
        {stopped && halted && <span class="enter-soft rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground">Stopped</span>}
        <div class="relative ml-auto h-1.5 w-28 overflow-hidden rounded-full bg-muted">
          <div class={cn('relative h-full overflow-hidden rounded-full transition-[width,background-color] duration-700 ease-[var(--ease)]', halted ? 'bg-muted-foreground/40' : 'bg-primary')} style={{ width: `${Math.max(4, (done / Math.max(1, b.todos.length)) * 100)}%` }}>
            {live && done < b.todos.length && <div class="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent" style={{ animation: 'sweep 1.6s linear infinite' }} />}
          </div>
        </div>
      </div>
      <ul class="space-y-1.5">
        {b.todos.map((t, i) => (
          <li key={i} class="flex items-center gap-2">
            <span class="grid size-[14px] place-items-center">
              {t.status === 'completed' ? <AnimatedCheck class="text-success" /> : t.status === 'in_progress' ? (live ? <Loader2 size={14} class="animate-spin text-primary" /> : <CircleDot size={14} class="text-muted-foreground" />) : <Circle size={14} class="text-muted-foreground/50" />}
            </span>
            <span class={cn('strike transition-colors', t.status === 'in_progress' && live ? 'font-medium text-foreground' : 'text-muted-foreground')} data-done={t.status === 'completed'}>
              {t.content}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Once answered (or skipped), a question stays in the transcript as a short summary. */
function AskSummary({ b }: { b: Extract<Block, { kind: 'ask' }> }) {
  if (b.status === 'pending') return null // the live question floats above the composer instead
  return (
    <div class={cn(useEnter(b.id, 'enter-soft'), 'rounded-lg border border-dashed px-3 py-2 text-[12.5px]')}>
      <div class="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <CircleHelp size={12} /> {b.status === 'skipped' ? 'Questions skipped' : 'You answered'}
      </div>
      {b.status === 'answered' && b.answers && (
        <div class="space-y-0.5">
          {b.answers.map((a, i) => (
            <div key={i} class="flex gap-2">
              <span class="shrink-0 text-muted-foreground">{b.questions[i]?.header ?? 'Q'}</span>
              <span class="min-w-0 select-text">{[...a.selected, ...(a.text ? [a.text] : [])].join(', ') || '—'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** The agent's question, floating above the composer. Several questions are stepped through one at a time. */
export function AskPanel({ b, threadId }: { b: Extract<Block, { kind: 'ask' }>; threadId?: string }) {
  const n = b.questions.length
  const [step, setStep] = useState(0)
  const [sel, setSel] = useState<string[][]>(() => b.questions.map(() => []))
  const [own, setOwn] = useState<string[]>(() => b.questions.map(() => ''))
  const patch = <T,>(arr: T[], i: number, v: T) => arr.map((x, j) => (j === i ? v : x))
  const q = b.questions[step]
  const open = q.options.length === 0
  const answered = (i: number) => sel[i].length > 0 || own[i].trim().length > 0
  const choose = (label: string) => {
    const has = sel[step].includes(label)
    setSel(patch(sel, step, q.multiSelect ? (has ? sel[step].filter((l) => l !== label) : [...sel[step], label]) : has ? [] : [label]))
    if (!q.multiSelect) setOwn(patch(own, step, '')) // one answer: either a choice or their own words
  }
  const typeOwn = (v: string) => {
    setOwn(patch(own, step, v))
    if (!open && !q.multiSelect && v) setSel(patch(sel, step, []))
  }
  const last = step === n - 1
  const send = () => void (threadId ? answerThreadQuestions(threadId, b.callId, b.questions.map((qq, i) => ({ question: qq.question, selected: sel[i], text: own[i].trim() || undefined }))) : answerQuestions(b.callId, b.questions.map((qq, i) => ({ question: qq.question, selected: sel[i], text: own[i].trim() || undefined }))))
  const skip = () => void (threadId ? answerThreadQuestions(threadId, b.callId, null) : answerQuestions(b.callId, null))
  const next = () => (last ? send() : setStep(step + 1))

  return (
    <div class="enter mx-auto mb-2 max-w-3xl overflow-hidden rounded-xl border border-primary/30 bg-card shadow-lg ring-4 ring-primary/5" role="group" aria-label="Question from Pengy">
      <div class="flex items-center gap-2 border-b bg-primary/5 px-3.5 py-2 text-[11px] font-medium uppercase tracking-wide text-primary">
        <CircleHelp size={13} /> Pengy has a question
        {n > 1 && (
          <div class="ml-auto flex items-center gap-1.5 normal-case tracking-normal">
            <button class="grid size-5 place-items-center rounded hover:bg-primary/10 disabled:opacity-30" disabled={step === 0} onClick={() => setStep(step - 1)} aria-label="Previous question">
              <ChevronLeft size={14} />
            </button>
            <span class="tabular-nums">{step + 1} of {n}</span>
            <button class="grid size-5 place-items-center rounded hover:bg-primary/10 disabled:opacity-30" disabled={last || !answered(step)} onClick={() => setStep(step + 1)} aria-label="Next question">
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      <div key={step} class="enter-soft px-3.5 py-3">
        <div class="flex items-start gap-2">
          <span class="mt-0.5 shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary">{q.header}</span>
          <p class="select-text text-[13.5px] font-medium leading-snug">{q.question}</p>
        </div>
        {!open && (
          <div class="mt-2.5 grid gap-1.5">
            {q.options.map((o) => {
              const on = sel[step].includes(o.label)
              return (
                <button
                  key={o.label}
                  type="button"
                  role={q.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  onClick={() => choose(o.label)}
                  class={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors', on ? 'border-primary bg-primary/5' : 'hover:bg-accent/60')}
                >
                  <span class={cn('mt-0.5 grid size-4 shrink-0 place-items-center border transition-colors', q.multiSelect ? 'rounded' : 'rounded-full', on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40')}>
                    {on && <Check size={11} strokeWidth={3} />}
                  </span>
                  <span class="min-w-0">
                    <span class="block text-[13px] font-medium leading-snug">{o.label}</span>
                    {o.description && <span class="mt-0.5 block text-xs leading-snug text-muted-foreground">{o.description}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        {open ? (
          <textarea
            rows={2}
            autofocus
            value={own[step]}
            onInput={(e) => typeOwn((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && answered(step)) {
                e.preventDefault()
                next()
              }
            }}
            placeholder={q.placeholder || 'Type your answer…'}
            class="mt-2.5 block w-full resize-y rounded-lg border bg-transparent px-3 py-2 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring"
          />
        ) : (
          <input
            value={own[step]}
            onInput={(e) => typeOwn((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing && answered(step)) next()
            }}
            placeholder="Or write your own answer…"
            class="mt-1.5 h-8 w-full rounded-lg border bg-transparent px-3 text-[13px] outline-none transition-shadow placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring"
          />
        )}
      </div>
      <div class="flex items-center gap-2 border-t px-3.5 py-2.5">
        {n > 1 && (
          <div class="mr-auto flex gap-1" aria-hidden="true">
            {b.questions.map((_, i) => (
              <span key={i} class={cn('h-1 rounded-full transition-all', i === step ? 'w-4 bg-primary' : answered(i) ? 'w-1.5 bg-primary/50' : 'w-1.5 bg-muted-foreground/25')} />
            ))}
          </div>
        )}
        <Button size="sm" variant="ghost" class={n > 1 ? '' : 'mr-auto'} onClick={skip}>Skip</Button>
        {step > 0 && <Button size="sm" variant="outline" onClick={() => setStep(step - 1)}>Back</Button>}
        <Button size="sm" disabled={last ? !b.questions.every((_, i) => answered(i)) : !answered(step)} onClick={next}>
          {last ? 'Send answers' : 'Next'}
        </Button>
      </div>
    </div>
  )
}

function isShellTool(name: string) {
  return name === 'execute' || name === 'bash' || name === 'bash_start'
}

function sandboxBadge(args: Record<string, unknown>) {
  const sb = settings.value?.sandbox ?? { enabled: true, network: false }
  if (!sb.enabled || args.unsandboxed === true) return { label: 'Unsandboxed', cls: 'bg-danger/15 text-danger' }
  if (sb.network || args.network === true) return { label: 'Sandboxed · Network', cls: 'bg-warning/20 text-warning' }
  return { label: 'Sandboxed · Offline', cls: 'bg-muted text-muted-foreground' }
}

function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const pending = b.status === 'pending'
  const [editing, setEditing] = useState(false)
  const single = b.requests.length === 1 ? b.requests[0] : null
  const isSingleShell = !!single && isShellTool(single.call.name)
  const canEdit = !!single && single.allowed.includes('edit')
  const initial = single ? (typeof single.call.args.command === 'string' ? (single.call.args.command as string) : JSON.stringify(single.call.args, null, 2)) : ''
  const [draft, setDraft] = useState(initial)
  const [netOpt, setNetOpt] = useState(Boolean(single?.call.args.network))
  const [unsandboxedOpt, setUnsandboxedOpt] = useState(Boolean(single?.call.args.unsandboxed))
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d))
  const label = { pending: 'Approval needed', approved: 'Approved', rejected: 'Rejected', edited: 'Approved with edits' }[b.status]
  const enter = useEnter(b.id)
  const sb = settings.value?.sandbox ?? { enabled: true, network: false }
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args) : null
  // Once decided, it is a record, not a prompt: one quiet line like a tool call, no box.
  if (!pending)
    return (
      <div class={cn(enter, 'flex items-center gap-2 px-1 py-1 text-[13px] text-muted-foreground')}>
        {b.status === 'rejected' ? <ShieldAlert size={13} class="shrink-0 text-danger/80" /> : <AnimatedCheck class="shrink-0 text-success/70" />}
        <span class="shrink-0">{label}</span>
        <span class="min-w-0 flex-1 truncate opacity-80">{b.requests.map((r) => toolMeta(r.call.name, r.call.args).label).join(' · ')}</span>
      </div>
    )
  const submitEdit = () => {
    const isCmd = single && typeof single.call.args.command === 'string'
    let args: Record<string, unknown>
    try {
      args = isCmd ? { ...single!.call.args, command: draft, ...(isSingleShell ? { network: netOpt, unsandboxed: unsandboxedOpt } : {}) } : JSON.parse(draft)
    } catch {
      return // invalid JSON: keep editing
    }
    send([{ type: 'edit', args }])
  }
  const approveWith = (extra: Record<string, unknown>) => {
    if (!single) return
    send([{ type: 'edit', args: { ...single.call.args, ...extra } }])
  }
  return (
    <div class={cn(enter, 'rounded-lg border border-warning/50 bg-warning/10 p-3')}>
      <div class="flex items-center gap-2 font-medium">
        <ShieldAlert size={15} class="text-warning" />
        <span>{label}</span>
        {singleBadge && <span class={cn('ml-auto rounded-full px-2 py-0.5 text-[10.5px] font-medium', singleBadge.cls)}>{singleBadge.label}</span>}
      </div>
      <Collapse open>
        <div class="space-y-2 pt-2">
          {b.requests.map((r: Request) => {
            const rb = !single && isShellTool(r.call.name) ? sandboxBadge(r.call.args) : null
            return (
              <div key={r.call.id}>
                <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <span>
                    The agent wants to <span class="font-medium text-foreground">{wants(r.call.name, r.call.args)}</span>.
                  </span>
                  {rb && <span class={cn('rounded-full px-2 py-0.5 text-[10.5px] font-medium', rb.cls)}>{rb.label}</span>}
                </p>
                {r.description && <p class="mt-0.5 text-xs text-muted-foreground">{r.description}</p>}
                {editing && single ? (
                  <div class="mt-1.5 space-y-2">
                    <textarea class="h-24 w-full resize-y rounded-md border bg-card p-2.5 font-mono text-xs outline-none focus:ring-2 focus:ring-ring" value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} spellcheck={false} />
                    {isSingleShell && (
                      <div class="flex flex-wrap gap-4 text-xs text-muted-foreground">
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={netOpt} onChange={(e) => setNetOpt((e.target as HTMLInputElement).checked)} />
                          Allow network for this command
                        </label>
                        <label class="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={unsandboxedOpt} onChange={(e) => setUnsandboxedOpt((e.target as HTMLInputElement).checked)} />
                          Run unsandboxed
                        </label>
                      </div>
                    )}
                  </div>
                ) : (
                  <pre class="mt-1.5 select-text overflow-x-auto whitespace-pre-wrap rounded-md border bg-card p-2.5 font-mono text-xs">{toolInput(r.call.name, r.call.args)}</pre>
                )}
              </div>
            )
          })}
        </div>
        <div class="mt-3 flex flex-wrap gap-2 pb-0.5">
          {editing ? (
            <>
              <Button size="sm" onClick={submitEdit}>Run edited</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <Button size="sm" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const })))}>Approve</Button>
              {isSingleShell && canEdit && sb.enabled && !sb.network && !single!.call.args.network && !single!.call.args.unsandboxed && (
                <Button size="sm" variant="outline" onClick={() => approveWith({ network: true })}>Allow network</Button>
              )}
              {isSingleShell && canEdit && sb.enabled && !single!.call.args.unsandboxed && (
                <Button size="sm" variant="outline" onClick={() => approveWith({ unsandboxed: true })}>Run unsandboxed</Button>
              )}
              {canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>}
            </>
          )}
          <Button size="sm" variant="danger" class="ml-auto" onClick={() => send(b.requests.map(() => ({ type: 'reject' as const, message: 'Rejected by the user.' })))}>
            Reject
          </Button>
        </div>
      </Collapse>
    </div>
  )
}

interface Command {
  name: string
  hint: string
}
const COMMANDS: Command[] = [{ name: '/compact', hint: 'Summarize earlier messages now to free up space' }]

/** Elapsed whole seconds since `startedAt`, ticking once per second while `active`. */
function useElapsed(startedAt: number | undefined, active: boolean) {
  const calc = () => (startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0)
  const [secs, setSecs] = useState(calc)
  useEffect(() => {
    if (!active || !startedAt) return
    setSecs(calc())
    const t = setInterval(() => setSecs(calc()), 1000)
    return () => clearInterval(t)
  }, [active, startedAt])
  return secs
}

/** Streaming text, folded away unless the user opens it. The words fade in as they arrive. */
function Stream({ text, streaming, label, doneLabel, meta, id, children }: { text: string; streaming: boolean; label: string; doneLabel: string; meta?: string; id: number; children?: ComponentChildren }) {
  const [open, setOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!streaming || !open) return
    const t = setInterval(() => body.current && (body.current.scrollTop = body.current.scrollHeight), 120) // follow the newest words as they are revealed
    return () => clearInterval(t)
  }, [streaming, open])
  return (
    <div class={useEnter(id)}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} class="group flex min-w-0 max-w-full items-center gap-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground">
        <ChevronRight size={12} class={cn('shrink-0 transition-transform duration-200', open && 'rotate-90')} />
        {streaming ? <span class="shimmer truncate font-medium">{label}</span> : <span class="truncate">{doneLabel}</span>}
        {meta && <span class="shrink-0 tabular-nums text-muted-foreground/70">{meta}</span>}
      </button>
      <Collapse open={open}>
        <div ref={body} class="mt-1.5 max-h-56 select-text overflow-y-auto whitespace-pre-wrap border-l-2 pl-3 text-xs leading-relaxed text-muted-foreground">
          <FadeText text={text} streaming={streaming} />
          {streaming && <Caret />}
        </div>
        {children}
      </Collapse>
    </div>
  )
}

function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
  const elapsed = useElapsed(b.startedAt, b.streaming)
  const secs = b.streaming ? elapsed : b.ms ? Math.round(b.ms / 1000) : 0
  const summary = thoughtSummary(b.text)
  const time = secs >= 1 ? `${secs}s` : undefined
  const label = summary ?? 'Thinking'
  const doneLabel = summary ?? (secs >= 2 ? `Thought for ${secs}s` : 'Thought')
  const meta = b.streaming || summary ? time : undefined
  return <Stream id={b.id} text={b.text} streaming={b.streaming} label={label} doneLabel={doneLabel} meta={meta} />
}

export function ThinkingRow({ label }: { label: string }) {
  const [startedAt] = useState(() => Date.now())
  const secs = useElapsed(startedAt, true)
  return (
    <div class="enter flex items-center gap-2 text-xs text-muted-foreground">
      <Sparkles size={13} class="animate-pulse text-primary" />
      <span class="shimmer font-medium">{label}</span>
      {secs >= 1 && <span class="tabular-nums text-muted-foreground/70">{secs}s</span>}
      <Dots />
    </div>
  )
}

function CompactNote({ b }: { b: Extract<Block, { kind: 'compacted' }> }) {
  const [open, setOpen] = useState(false)
  const enter = useEnter(b.id)
  if (b.streaming) return <Stream id={b.id} text={b.summary ?? ''} streaming label="Summarizing our conversation" doneLabel="Earlier messages summarized" />
  return (
    <div class={enter}>
      <div class="flex items-center gap-3 py-1 text-[11.5px] text-muted-foreground">
        <span class="h-px flex-1 bg-border" />
        <button
          type="button"
          disabled={!b.summary}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          title="Older messages were summarized so the conversation fits the model's context window. The full history is still here."
          class="flex items-center gap-1 transition-colors enabled:hover:text-foreground"
        >
          Earlier messages summarized
          {b.summary && <ChevronRight size={11} class={cn('transition-transform duration-200', open && 'rotate-90')} />}
        </button>
        <span class="h-px flex-1 bg-border" />
      </div>
      {b.summary && (
        <Collapse open={open}>
          <div class="mb-1 max-h-56 select-text overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{b.summary}</div>
        </Collapse>
      )}
    </div>
  )
}

const compactTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** How full the model's context window is, as of the last model call. Opens a short explanation with a Summarize action. */
function ContextMeter({ used, limit, onCompact, disabled }: { used: number; limit: number; onCompact: () => void; disabled: boolean }) {
  const pct = Math.min(100, Math.round((used / limit) * 100))
  const hot = pct >= 75
  const left = Math.max(0, limit - used)
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label="Context window" class="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11.5px] tabular-nums text-muted-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent">
          <svg width="14" height="14" viewBox="0 0 14 14" class="-rotate-90">
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray={`${(pct / 100) * 34.56} 34.56`} class={hot ? 'text-warning' : ''} style={{ transition: 'stroke-dasharray 400ms ease' }} />
          </svg>
          {compactTokens(used)} / {compactTokens(limit)}
        </button>
      </MenuTrigger>
      <MenuContent align="end" side="top" class="w-72 p-3">
        <div class="flex items-baseline justify-between">
          <span class="text-[13px] font-medium">Context window</span>
          <span class="text-xs tabular-nums text-muted-foreground">{pct}% full</span>
        </div>
        <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
          <div class={cn('h-full rounded-full transition-[width] duration-500 ease-[var(--ease)]', hot ? 'bg-warning' : 'bg-primary')} style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
        <p class="mt-2 text-xs tabular-nums text-muted-foreground">
          {used.toLocaleString()} of {limit.toLocaleString()} tokens used, about {left.toLocaleString()} left.
        </p>
        <p class="mt-2 text-xs leading-relaxed text-muted-foreground">
          This is how much of the conversation the model can keep in mind at once. When it gets close to full, older messages are summarized automatically so the model can keep going. Your chat history stays here in full.
        </p>
        <MenuSeparator />
        <MenuItem onSelect={onCompact} disabled={disabled} class="justify-between">
          Summarize now
          <span class="text-[11px] text-muted-foreground">/compact</span>
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

function ErrorCard({ id, message }: { id: number; message: string }) {
  return (
    <div class={cn(useEnter(id), 'flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3')}>
      <TriangleAlert size={15} class="mt-0.5 shrink-0 text-danger" />
      <span class="select-text whitespace-pre-wrap text-[13px]">{message}</span>
    </div>
  )
}

// ---------- chrome ----------
function ModelPicker() {
  return <ModelSelect variant="toolbar" />
}

function PermissionPicker() {
  const s = settings.value
  if (!s) return null
  const cur = PERMISSION_MODES.find((m) => m.id === s.permissionMode) ?? PERMISSION_MODES[0]
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" class={cn(s.permissionMode === 'auto' && 'text-warning hover:text-warning')}>
          {s.permissionMode === 'auto' && <TriangleAlert size={12} />}
          {cur.label} <ChevronDown size={12} />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" class="w-72">
        <MenuLabel>When the agent wants to act</MenuLabel>
        {PERMISSION_MODES.map((m) => (
          <MenuItem key={m.id} onSelect={() => updateSettings({ permissionMode: m.id })} class="items-start">
            <div class="min-w-0 flex-1">
              <div class={cn('font-medium', m.id === 'auto' && 'text-warning')}>{m.label}</div>
              <div class="text-xs text-muted-foreground">{m.hint}</div>
            </div>
            {m.id === s.permissionMode && <Check size={13} class="mt-0.5 text-primary" />}
          </MenuItem>
        ))}
        <MenuSeparator />
        <div class={cn('px-2 py-1.5 text-[11.5px]', !s.sandbox.enabled && s.permissionMode === 'auto' ? 'text-warning' : 'text-muted-foreground')}>
          {s.sandbox.enabled ? `Sandbox on · ${s.sandbox.network ? 'Network allowed' : 'Offline by default'}.` : 'Sandbox off (change in Settings → Advanced).'}{' '}
          Applies from the next message.
        </div>
      </MenuContent>
    </Menu>
  )
}

function Setup() {
  const s = settings.value
  if (!s || s.models.length > 0) return null
  return (
    <div class="enter mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
      <TriangleAlert size={14} class="text-warning" />
      <span class="flex-1">Connect a provider in Settings to get models.</span>
      <Button size="sm" variant="outline" onClick={() => ((settingsTab.value = 'providers'), (settingsOpen.value = true))}>
        Connect a provider
      </Button>
    </div>
  )
}

const CHIP = {
  thinking: ['Thinking', 'bg-primary/10 text-primary'],
  summarizing: ['Summarizing', 'bg-primary/10 text-primary'],
  working: ['Working', 'bg-primary/10 text-primary'],
  approval: ['Needs approval', 'bg-warning/15 text-warning'],
  asking: ['Waiting for you', 'bg-warning/15 text-warning'],
  done: ['Done', 'bg-success/15 text-success'],
  stopped: ['Stopped', 'bg-muted text-muted-foreground'],
  error: ['Error', 'bg-danger/10 text-danger']
} as const

export function Chat({ sidebarOpen, paneOpen, onToggleSidebar, onTogglePane }: { sidebarOpen: boolean; paneOpen: boolean; onToggleSidebar: () => void; onTogglePane: () => void }) {
  const id = activeId.value
  const st = stateOf(id)
  // What was already in the chat when it was opened shows at once; see Calm.
  const calm = useRef<{ id: string | null; seq: number | null }>({ id: null, seq: null })
  if (calm.current.id !== id) calm.current = { id, seq: null }
  const loaded = id ? states.value[id] : undefined
  if (calm.current.seq === null && loaded) calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq // a message just sent in a new chat still animates in
  const calmSeq = calm.current.seq ?? 0
  const { ref: scroller, follow } = useStickToBottom<HTMLDivElement>()
  const [threadDraft, setThreadDraft] = useState('')
  const draft = id === null ? draftText.value : threadDraft
  const setDraft = (v: string) => (id === null ? setDraftText(v) : setThreadDraft(v))
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const curThread = threads.value.find((t) => t.id === id)
  const parentThread = curThread?.parentId ? threads.value.find((t) => t.id === curThread.parentId) : undefined
  const title = curThread?.title ?? 'New chat'
  // The title fades only when it changes within the same chat (a written title replaces the first one), not when switching chats.
  const lastTitle = useRef({ id, title })
  const titleChanged = lastTitle.current.id === id && lastTitle.current.title !== title
  lastTitle.current = { id, title }

  const running = st.status === 'running'
  const thinking = shouldShowThinking(st)
  const hasAssistant = st.blocks.some((b) => b.kind !== 'user')
  const pendingAsk = [...st.blocks].reverse().find((b): b is Extract<Block, { kind: 'ask' }> => b.kind === 'ask' && b.status === 'pending')
  const asking = !!pendingAsk
  const chip = st.status === 'approval' ? (asking ? 'asking' : 'approval') : st.status === 'stopped' ? 'stopped' : st.status === 'error' ? 'error' : running ? (st.compacting ? 'summarizing' : hasAssistant ? 'working' : 'thinking') : st.status === 'idle' && hasAssistant ? 'done' : null
  const blocked = st.status === 'approval'
  const queue = queueOf(id)

  const [pick, setPick] = useState(0)
  const compactNow = () => {
    const id = activeId.value
    if (!id || running || blocked) return
    follow()
    void invoke('agent:compact', id)
  }
  const runCommand = (c: Command) => {
    setDraft('')
    if (input.current) input.current.style.height = ''
    if (c.name === '/compact') compactNow()
  }
  // Typing "/" at the start offers the commands that match so far.
  const typed = draft.startsWith('/') && !/\s/.test(draft) ? draft.toLowerCase() : null
  const matches = typed ? COMMANDS.filter((c) => c.name.startsWith(typed)) : []
  const menuOpen = matches.length > 0 && !running && !blocked
  const submit = () => {
    if (!draft.trim() && !pending.value.length) return
    const cmd = COMMANDS.find((c) => c.name === draft.trim())
    if (cmd) return running || blocked ? undefined : runCommand(cmd)
    follow() // glide down to the new message and keep following the reply
    const text = withQuotes(draft.trim(), quotes.value)
    const atts = pending.value.map((p) => p.att)
    // While the agent works, or waits on the user, the message joins the queue and goes out when the run ends.
    if (running || blocked) {
      if (!queueMessage(text, atts)) return void (notice.value = 'The queue is full (10 messages).')
    } else void sendMessage(text, atts)
    releasePending()
    clearQuotes()
    setDraft('')
    if (input.current) input.current.style.height = ''
  }
  // A file dropped anywhere in the window attaches to the message, rather than navigating the window to it.
  useEffect(() => {
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const over = (e: DragEvent) => isFiles(e) && e.preventDefault()
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return
      e.preventDefault()
      if (!e.dataTransfer?.files.length) return
      if ((e.target as HTMLElement).closest?.('[data-attach-zone]')) return
      void addFiles([...e.dataTransfer.files])
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => (window.removeEventListener('dragover', over), window.removeEventListener('drop', drop))
  }, [])
  // Esc stops a run from anywhere, unless a menu or dialog is using it.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=menu],[role=dialog]')) return
      if (st.status === 'running' || st.status === 'approval') void stopRun()
    }
    addEventListener('keydown', h)
    return () => removeEventListener('keydown', h)
  }, [st.status])
  // Focus the composer when switching chats, and fit textarea height to any persisted draft.
  useEffect(() => {
    input.current?.focus()
    if (input.current) {
      input.current.style.height = 'auto'
      input.current.style.height = Math.min(input.current.scrollHeight, 192) + 'px'
    }
    clearQuotes()
  }, [id])

  return (
    <main class="flex min-w-0 flex-1 flex-col bg-background">
      <header class="drag flex h-12 shrink-0 items-center gap-2 border-b pr-3 transition-[padding] duration-300 ease-[var(--ease)]" style={{ paddingLeft: sidebarOpen ? 12 : 84 }}>
        <Tip label="Toggle sidebar  ⌘B">
          <Button variant="ghost" size="icon" onClick={onToggleSidebar}>
            <PanelLeft size={15} />
          </Button>
        </Tip>
        <span key={title} class={cn('truncate font-medium', titleChanged && 'enter-soft')}>{title}</span>
        {curThread?.parentId && (
          parentThread ? (
            <Tip label={`Open parent chat: ${parentThread.title}`}>
              <button
                type="button"
                onClick={() => void selectThread(parentThread.id)}
                class="enter-soft flex max-w-44 shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <GitFork size={10} class="shrink-0" />
                <span class="truncate">from {parentThread.title}</span>
              </button>
            </Tip>
          ) : (
            <span class="enter-soft flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              <GitFork size={10} class="shrink-0" />
              <span>Forked</span>
            </span>
          )
        )}
        {chip && (
          <span key={chip} class={cn('enter-soft flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium', CHIP[chip][1])}>
            {(chip === 'working' || chip === 'thinking' || chip === 'summarizing') && <span class="size-1.5 animate-pulse rounded-full bg-current" />}
            {CHIP[chip][0]}
          </span>
        )}
        <div class="ml-auto flex items-center gap-0.5">
          {id && st.blocks.length > 0 && (
            <Tip label="Fork chat">
              <Button variant="ghost" size="icon" disabled={running || blocked} aria-label="Fork chat" onClick={() => void forkThread(id)}>
                <GitFork size={14} />
              </Button>
            </Tip>
          )}
          <Tip label="Toggle panel  ⌘\">
            <Button variant="ghost" size="icon" onClick={onTogglePane}>
              <PanelRight size={15} class={cn('transition-colors', paneOpen && 'text-primary')} />
            </Button>
          </Tip>
        </div>
      </header>

      <QuoteOnSelect root={scroller} onAdd={() => input.current?.focus()} />
      <div ref={scroller} class="scroll-y flex-1">
        {st.blocks.length === 0 ? (
          <div class="enter grid h-full place-items-center px-6">
            <div class="text-center">
              <div class="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                <Sparkles size={20} />
              </div>
              <div class="text-lg font-semibold tracking-tight">What should we work on?</div>
              <div class="mt-3 flex justify-center">
                {(() => {
                  const p = activeProject()
                  const tree = workspaceTree.value
                  const wsId = activeWorkspaceId.value ?? tree.workspaces[0]?.id
                  const wsProjects = wsId ? tree.projects.filter((x) => x.workspaceId === wsId) : tree.projects
                  const pickProject = (pid: string | null) => (id === null ? void setDraftProject(pid) : void moveThread(id, pid))
                  return (
                    <Menu>
                      <MenuTrigger asChild>
                        <button class="flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 text-[13px] text-foreground shadow-xs transition-colors hover:bg-accent">
                          <Folder size={13} class={cn(p?.folderPath ? 'text-primary' : 'text-muted-foreground')} />
                          <span class="max-w-[220px] truncate">{p ? p.name : 'No project'}</span>
                          {p?.folderPath && <span class="text-xs text-muted-foreground">({baseName(p.folderPath)})</span>}
                          <ChevronDown size={13} class="text-muted-foreground" />
                        </button>
                      </MenuTrigger>
                      <MenuContent class="w-60">
                        <MenuLabel>Project</MenuLabel>
                        {wsProjects.map((proj) => (
                          <MenuItem key={proj.id} onSelect={() => pickProject(proj.id)}>
                            <Folder size={13} class={cn(proj.folderPath ? 'text-primary' : 'text-muted-foreground')} />
                            <span class="flex-1 truncate">{proj.name}</span>
                            {p?.id === proj.id && <Check size={13} class="text-primary" />}
                          </MenuItem>
                        ))}
                        <MenuSeparator />
                        <MenuItem onSelect={() => pickProject(null)}>
                          <span class="flex-1 truncate">No project</span>
                          {!p && <Check size={13} class="text-primary" />}
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  )
                })()}
              </div>
            </div>
          </div>
        ) : (
          <Calm.Provider value={calmSeq}>
          <div key={id} class="mx-auto flex max-w-3xl flex-col gap-3 px-6 py-6">
            <Blocks
              st={st}
              status={st.status}
              onRewind={id ? (idx) => {
                void rewindTo(id, idx).then((res) => {
                  if (!res) return
                  const { question } = splitQuotes(res.text)
                  setDraft(question || res.text)
                  input.current?.focus()
                })
              } : undefined}
              onFork={id ? (idx, text) => {
                void forkThread(id, idx).then((forked) => {
                  if (!forked) return
                  const { question } = splitQuotes(text)
                  setThreadDraft(question || text)
                  requestAnimationFrame(() => {
                    if (!input.current) return
                    input.current.focus()
                    input.current.style.height = 'auto'
                    input.current.style.height = Math.min(input.current.scrollHeight, 192) + 'px'
                  })
                })
              } : undefined}
            />
            {st.status === 'stopped' && (
              <div class="enter flex items-center gap-2 text-xs text-muted-foreground">
                <Square size={10} fill="currentColor" /> Stopped. Send a message to continue.
              </div>
            )}
            {thinking && <ThinkingRow label={st.compacting ? 'Summarizing our conversation' : 'Thinking'} />}
            {blocked && pendingApproval(st) && (
              <p class="enter flex items-center gap-1 text-muted-foreground">
                Waiting for your decision <Caret />
              </p>
            )}
          </div>
          </Calm.Provider>
        )}
      </div>

      <div class="shrink-0 px-6 pb-5">
        <Setup />
        {pendingAsk && <AskPanel key={pendingAsk.callId} b={pendingAsk} />}
        <div
          data-attach-zone
          class={cn('relative mx-auto max-w-3xl rounded-xl border bg-card shadow-sm transition-shadow focus-within:ring-2 focus-within:ring-ring', over && 'ring-2 ring-primary')}
          onDragOver={(e) => {
            if (!e.dataTransfer?.types.includes('Files')) return
            e.preventDefault()
            setOver(true)
          }}
          onDragLeave={(e) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(false)
          }}
          onDrop={(e) => {
            if (!e.dataTransfer?.files.length) return
            e.preventDefault()
            setOver(false)
            void addFiles([...e.dataTransfer.files])
          }}
        >
          {over && <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl bg-card/90 text-[13px] font-medium text-primary">Drop to attach</div>}
          {queue.items.length > 0 && (
            <div class="space-y-1 border-b px-3 py-2">
              <div class="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                <span>{queue.paused ? `Queue paused · ${queue.items.length}` : `Queued · ${queue.items.length}`}</span>
                <span class="ml-auto flex gap-1 normal-case tracking-normal">
                  {queue.paused && <button class="rounded px-1.5 py-0.5 text-primary hover:bg-primary/10" onClick={resumeQueue}>Resume</button>}
                  <button class="rounded px-1.5 py-0.5 hover:bg-accent" onClick={clearQueued}>Clear</button>
                </span>
              </div>
              {queue.items.map((m, i) => (
                <div key={m.id} class="enter-soft flex items-center gap-2 rounded-md bg-muted/60 py-1 pl-2.5 pr-1 text-xs">
                  <span class="w-3 shrink-0 text-muted-foreground">{i + 1}</span>
                  <span class="min-w-0 flex-1 truncate">{m.text || m.attachments.map((a) => a.name).join(', ')}</span>
                  {m.attachments.length > 0 && m.text && <span class="shrink-0 text-muted-foreground">+{m.attachments.length} file{m.attachments.length > 1 ? 's' : ''}</span>}
                  <button class="grid size-5 shrink-0 place-items-center rounded hover:bg-accent" aria-label="Remove from queue" onClick={() => void unqueue(m.id)}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {pending.value.length > 0 && (
            <div class="flex flex-wrap gap-1.5 px-3 pt-3">
              {pending.value.map((p) => (
                <AttachChip key={p.att.id} a={p.att} preview={p.preview} onRemove={() => removePending(p.att.id)} />
              ))}
            </div>
          )}
          {quotes.value.length > 0 && (
            <div class="flex flex-col gap-1.5 px-3 pt-3">
              {quotes.value.map((q, i) => (
                <div key={q.text + i} class="enter-soft group/q flex items-start gap-2 rounded-md border-l-2 border-primary/50 bg-muted/60 py-1.5 pl-2.5 pr-1.5 text-xs text-muted-foreground">
                  <div class="min-w-0 flex-1">
                    {q.from && <div class="mb-0.5 text-[10px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
                    <div class="line-clamp-2 whitespace-pre-wrap">{q.text}</div>
                  </div>
                  <button class="grid size-5 shrink-0 place-items-center rounded hover:bg-accent hover:text-foreground" aria-label="Remove quote" onClick={() => removeQuote(i)}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {menuOpen && (
            <div role="listbox" class="enter-soft absolute inset-x-0 bottom-full mb-2 overflow-hidden rounded-xl border bg-popover p-1 shadow-lg">
              {matches.map((c, i) => (
                <button
                  key={c.name}
                  role="option"
                  aria-selected={i === pick}
                  class={cn('flex w-full items-baseline gap-3 rounded-lg px-3 py-2 text-left text-[13px] transition-colors', i === pick ? 'bg-accent' : 'hover:bg-accent/60')}
                  onMouseEnter={() => setPick(i)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    runCommand(c)
                  }}
                >
                  <span class="font-medium">{c.name}</span>
                  <span class="text-muted-foreground">{c.hint}</span>
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            rows={1}
            value={draft}
            placeholder={blocked ? (asking ? 'Answer the question above, or queue a message' : 'Approve or reject the action above, or queue a message') : running ? 'Pengy is working… type to queue the next message' : 'Ask Pengy to do something…'}
            class="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 outline-none placeholder:text-muted-foreground"
            onPaste={(e) => {
              const files = [...(e.clipboardData?.files ?? [])]
              if (!files.length) return // plain text pastes as usual
              e.preventDefault()
              void addFiles(files)
            }}
            onInput={(e) => {
              const t = e.target as HTMLTextAreaElement
              setDraft(t.value)
              setPick(0)
              t.style.height = 'auto'
              t.style.height = Math.min(t.scrollHeight, 192) + 'px'
            }}
            onKeyDown={(e) => {
              if (menuOpen) {
                const n = matches.length
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
                  return
                }
                if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
                  e.preventDefault()
                  runCommand(matches[Math.min(pick, n - 1)])
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setDraft('')
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <div class="mt-3 flex items-center gap-1.5 px-2 pb-2">
            <input ref={picker} type="file" multiple hidden onChange={(e) => {
              const el = e.target as HTMLInputElement
              void addFiles([...(el.files ?? [])])
              el.value = ''
            }} />
            <Tip label="Attach files or images">
              <Button variant="ghost" size="icon" aria-label="Attach" onClick={() => picker.current?.click()}>
                <Paperclip size={14} />
              </Button>
            </Tip>
            <ModelPicker />
            <PermissionPicker />
            <div class="ml-auto flex items-center gap-1.5">
              {st.usage && <ContextMeter used={st.usage.input} limit={st.usage.limit} onCompact={compactNow} disabled={running || blocked} />}
              {(running || blocked) && (draft.trim() || pending.value.length > 0) && (
                <Button size="icon" class="rounded-full" onClick={submit} aria-label="Add to queue" title="Add to queue  Enter">
                  <ListPlus size={14} />
                </Button>
              )}
              {running || blocked ? (
                <Button size="icon" variant="outline" class="pop rounded-full" onClick={() => void stopRun()} aria-label="Stop" title="Stop  Esc">
                  <Square size={11} fill="currentColor" />
                </Button>
              ) : (
                <Button size="icon" class="rounded-full" disabled={!draft.trim() && !pending.value.length} onClick={submit} aria-label="Send">
                  <ArrowUp size={14} />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
