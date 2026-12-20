import { ChevronRight, FileText, GitFork, ListChecks, Loader2, MessageSquarePlus, RotateCcw, Sparkles, TriangleAlert, Circle, CircleDot, Quote as QuoteIcon, X } from 'lucide-preact'
import { createContext, type ComponentChildren } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import { groupBlocks } from '@/groups'
import { sizeLabel, thumbOf, type Attachment } from '@/attachments'
import { addQuote, quotes, splitQuotes } from '@/quotes'
import { createSideChat, stateOf } from '@/agent'
import { activeId, providerLabel } from '@/state'
import { thoughtSummary, type Block, type Status, type TState } from '../../../../shared/transcript'
import { cn } from '@/lib/utils'
import { assertNever } from '../../../../shared/assert-never'
import { FadeText, Markdown } from '../Markdown'
import { A2UISurfaceView } from '../A2UISurfaceView'
import { Tip } from '../ui/tooltip'
import { AnimatedCheck, Caret, Collapse, Dots } from '../ui/motion'
import { ToolCard, ToolGroup } from './tool-display'
import { AskSummary } from './ask'
import { ApprovalCard } from './approval'

// ---------- blocks ----------
/**
 * Blocks with an id at or below this were already on screen when the chat was opened. They appear at once; only blocks that
 * arrive afterwards fade in, so switching chats looks the same every time.
 */
export const Calm = createContext(0)

export const useEnter = (id: number, cls = 'enter') => (useContext(Calm) >= id ? '' : cls)

export function Thumb({ id, name, class: cls }: { id: string; name: string; class?: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => void thumbOf(id).then(setSrc), [id])
  return src ? <img src={src} alt={name} class={cn('object-cover', cls)} draggable={false} /> : <div class={cn('animate-pulse bg-muted', cls)} />
}

export function AttachChip({ a, preview, onRemove }: { a: Attachment; preview?: string; onRemove?: () => void }) {
  return (
    <div class="enter-soft flex max-w-56 items-center gap-2 rounded-lg border bg-card py-1 pl-1 pr-2 text-xs">
      {a.kind === 'image' ? (preview ? <img src={preview} alt="" class="size-8 rounded-md object-cover" /> : <Thumb id={a.id} name={a.name} class="size-8 rounded-md" />) : <div class="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><FileText size={15} /></div>}
      <div class="min-w-0 flex-1">
        <div class="truncate font-medium" title={a.name}>{a.name}</div>
        <div class="text-[11px] text-muted-foreground">{sizeLabel(a.size)}</div>
      </div>
      {onRemove && (
        <button class="grid size-5 shrink-0 place-items-center rounded-md hover:bg-accent" aria-label={`Remove ${a.name}`} onClick={onRemove}>
          <X size={12} />
        </button>
      )}
    </div>
  )
}

export function UserMsg({ id, text, attachments, onRewind, onFork, busy, sideChatIndex }: { id: number; text: string; attachments?: Attachment[]; onRewind?: () => void; onFork?: () => void; busy?: boolean; sideChatIndex: number }) {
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
          {q.from && <div class="mb-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70">{q.from}</div>}
          <div class="line-clamp-4 select-text whitespace-pre-wrap">{q.text}</div>
        </div>
      ))}
      {question && <div class="select-text whitespace-pre-wrap rounded-xl rounded-br-md bg-accent px-3.5 py-2.5 leading-relaxed">{question}</div>}
      {(onRewind || onFork) && (
        <div class="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
          {onRewind && (
            <Tip label="Rewind & edit">
              <button
                type="button"
                disabled={busy}
                aria-label="Rewind and edit"
                class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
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
                class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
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
export function QuoteOnSelect({ root, onAdd }: { root: { current: HTMLElement | null }; onAdd: () => void }) {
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

export function TextBlock({ b, sideChatIndex }: { b: Extract<Block, { kind: 'text' }>; sideChatIndex?: number }) {
  return (
    <div class={useEnter(b.id)} data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`}>
      <Markdown text={b.text} streaming={b.streaming} />
    </div>
  )
}

/** One non-user block of the transcript. A new block kind that is not handled here fails the build. */
function BlockContent({ b, status, livePlan, threadId, sideChatIndex }: { b: Exclude<Block, { kind: 'user' }>; status: Status; livePlan: boolean; threadId?: string; sideChatIndex?: number }) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} sideChatIndex={sideChatIndex} />
    case 'model_change':
      return <ModelChange b={b} />
    case 'tool':
      return <ToolCard b={b} threadId={threadId} />
    case 'plan':
      return <PlanCard b={b} live={livePlan && (status === 'running' || status === 'approval')} stopped={livePlan && (status === 'stopped' || status === 'error')} />
    case 'approval':
      return <ApprovalCard b={b} threadId={threadId} />
    case 'thought':
      return <ThoughtBlock b={b} />
    case 'a2ui':
      return <A2UISurfaceView code={b.surface} className="overflow-auto rounded-lg border bg-card p-4" />
    case 'compacted':
      return <CompactNote b={b} />
    case 'ask':
      return <AskSummary b={b} />
    case 'error':
      return <ErrorCard id={b.id} message={b.message} />
    default:
      return assertNever(b)
  }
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
        if (b.kind === 'approval' && b.status === 'approved') return null
        if (b.kind === 'user') {
          const idx = ++userIdx
          return <UserMsg key={b.id} id={b.id} text={b.text} attachments={b.attachments} busy={busy} sideChatIndex={idx} onRewind={onRewind ? () => onRewind(idx) : undefined} onFork={onFork ? () => onFork(idx, b.text) : undefined} />
        }
        const content = <BlockContent b={b} status={status} livePlan={b.id === lastPlanId} threadId={threadId} sideChatIndex={sideChatIndex} />
        return <div key={b.id} class="contents" data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatLabel}>{content}</div>
      })}
    </>
  )
}

export function modelName(id: string) {
  const i = id.indexOf(':')
  return i < 0 ? id : `${providerLabel(id.slice(0, i))} · ${id.slice(i + 1)}`
}

export function ModelChange({ b }: { b: Extract<Block, { kind: 'model_change' }> }) {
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
export function PlanCard({ b, live, stopped }: { b: Extract<Block, { kind: 'plan' }>; live: boolean; stopped: boolean }) {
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
        {stopped && halted && <span class="enter-soft rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Stopped</span>}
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

/** Elapsed whole seconds since `startedAt`, ticking once per second while `active`. */
export function useElapsed(startedAt: number | undefined, active: boolean) {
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
export function Stream({ text, streaming, label, doneLabel, meta, id, children }: { text: string; streaming: boolean; label: string; doneLabel: string; meta?: string; id: number; children?: ComponentChildren }) {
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

export function ThoughtBlock({ b }: { b: Extract<Block, { kind: 'thought' }> }) {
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

export function CompactNote({ b }: { b: Extract<Block, { kind: 'compacted' }> }) {
  const [open, setOpen] = useState(false)
  const enter = useEnter(b.id)
  if (b.streaming) return <Stream id={b.id} text={b.summary ?? ''} streaming label="Summarizing our conversation" doneLabel="Earlier messages summarized" />
  return (
    <div class={enter}>
      <div class="flex items-center gap-3 py-1 text-xs text-muted-foreground">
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

export function ErrorCard({ id, message }: { id: number; message: string }) {
  return (
    <div class={cn(useEnter(id), 'flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3')}>
      <TriangleAlert size={15} class="mt-0.5 shrink-0 text-danger" />
      <span class="select-text whitespace-pre-wrap text-[13px]">{message}</span>
    </div>
  )
}
