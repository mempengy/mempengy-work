import { ChevronDown, FileText, Globe, Loader2, PanelRight, SquareTerminal, TriangleAlert, Users, Wrench } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { summarize } from '@/groups'
import { activeId } from '@/state'
import { type Block } from '../../../../shared/transcript'
import { openTab, layoutOf } from '@/tabs'
import { setPane } from '@/layout'
import { cn } from '@/lib/utils'
import { FlowLinkCard } from '../FlowLinkCard'
import { A2UILinkCard } from '../A2UILinkCard'
import { HtmlLinkCard } from '../HtmlLinkCard'
import { AnimatedCheck, Collapse } from '../ui/motion'
import { useEnter } from './enter'

// ---------- tool presentation ----------
export const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p

export const host = (u: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`).host
  } catch {
    return u
  }
}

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
  office_create: ['Created “{x}”', 'Creating “{x}”', (a) => a('title')],
  office_outline: ['Looked at the file', 'Looking at the file'],
  office_read: ['Read part of the file', 'Reading part of the file'],
  office_find: ['Searched the file', 'Searching the file'],
  office_preview: ['Looked at the file', 'Looking at the file'],
  office_replace: ['Replaced text in the file', 'Replacing text in the file'],
  pptx_edit: ['Edited the deck', 'Editing the deck'],
  xlsx_write: ['Wrote cells', 'Writing cells'],
  artifact_section: ['Wrote “{x}”', 'Writing “{x}”', (a) => a('heading')],
  artifact_edit: ['Edited the document', 'Editing the document'],
  artifact_rename: ['Renamed an artifact', 'Renaming an artifact'],
  artifact_read: ['Read the document', 'Reading the document'],
  artifact_list: ['Checked the documents', 'Checking the documents'],
  artifact_comments: ['Read the comments', 'Reading the comments'],
  artifact_comment_reply: ['Replied to a comment', 'Replying to a comment'],
  artifact_comment_resolve: ['Resolved a comment', 'Resolving a comment'],
  artifact_comment_add: ['Commented on the document', 'Commenting on the document']
}

export const humanize = (name: string) => {
  const t = name.replace(/[_-]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Icon and plain-language label for a call. The raw payload is not part of it; it is shown on expand. */
export function toolMeta(name: string, args: Record<string, unknown>, running = false) {
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '')
  const icon = name === 'execute' || name === 'bash' || name === 'bash_start' ? <SquareTerminal size={14} /> : name.startsWith('browser_') ? <Globe size={14} /> : name === 'task' ? <Users size={14} /> : ['read_file', 'write_file', 'edit_file', 'delete', 'ls', 'glob', 'grep'].includes(name) || name.startsWith('artifact_') ? <FileText size={14} /> : <Wrench size={14} />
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
  return `use ${humanize(name).toLowerCase()}`
}

/** What went in: the command for a shell call, else the arguments as JSON (nothing if there are none). */
export function toolInput(name: string, args: Record<string, unknown>) {
  if ((name === 'execute' || name === 'bash' || name === 'bash_start') && typeof args.command === 'string') return args.command
  const long = Object.entries(args).filter(([, v]) => v !== undefined && v !== '')
  return long.length ? JSON.stringify(Object.fromEntries(long), null, 2) : ''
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

export function ToolCard({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  if (b.name === 'task') return <DelegationRow b={b} threadId={threadId} />
  const running = b.state === 'running' || b.state === 'waiting'
  const m = toolMeta(b.name, b.args, running)
  const [open, setOpen] = useState(false)
  const input = toolInput(b.name, b.args)
  const shell = b.name === 'bash' || b.name === 'bash_start' || b.name === 'execute'
  // A command's end is what matters (the error, the summary), so a long output keeps its tail; anything else keeps its start.
  const output = b.output ? (b.output.length <= 2000 ? b.output : shell ? '… earlier output hidden\n' + b.output.slice(-4000) : b.output.slice(0, 2000) + '\n… (truncated)') : ''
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
        {shell ? (
          <div class="ml-[11px] mt-1 max-h-80 select-text overflow-auto rounded-md bg-zinc-950 px-3 py-2 font-mono text-xs leading-5 text-zinc-300">
            {input && (
              <pre class="whitespace-pre-wrap text-zinc-100">
                <span class="select-none text-emerald-400">$ </span>
                {input}
              </pre>
            )}
            {output && <pre class="mt-1 whitespace-pre-wrap text-zinc-400">{output}</pre>}
          </div>
        ) : (
          <div class="ml-[11px] mt-0.5 flex max-h-72 select-text flex-col gap-2 overflow-auto border-l pl-3 font-mono text-xs text-muted-foreground">
            {input && <pre class="whitespace-pre-wrap">{input}</pre>}
            {output && <pre class="whitespace-pre-wrap border-t border-dashed pt-2">{output}</pre>}
          </div>
        )}
      </Collapse>
    </div>
  )
}

/** Several tool calls in a row, folded into one line. Open while it is live; the user can toggle it. */
export function ToolGroup({ tools, threadId }: { tools: Extract<Block, { kind: 'tool' }>[]; threadId?: string }) {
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
