import { computed, signal } from '@preact/signals'
import { Check, MessageSquarePlus, Quote, Send, Sparkles, Trash2, Undo2, X } from 'lucide-preact'
import type { RefObject } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { createSideChat, sendMessage, stateOf } from '@/agent'
import { notice, settings } from '@/state'
import { docList } from '@/docs'
import { addQuote } from '@/quotes'
import { cn } from '@/lib/utils'
import type { Comment } from '../../../shared/ipc'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Input } from './ui/input'
import { api } from '@/api'
import { useAnimatedPresence } from './ui/motion'
import { actorName, personaName } from '../state'
import { mentionMembersInComment } from '../huddle/mention'
import { memberLook } from '../huddle/components/HuddleMessages'
import { MemberAvatar } from '../huddle/components/MemberAvatar'

/** Id of the document shown in the editor; comments belong to it. */
export const currentDoc = signal<number | null>(null)
export const comments = signal<Comment[]>([])
export const commentsOpen = signal(false)
export const focusedComment = signal<number | null>(null)
export const openCount = computed(() => comments.value.filter((c) => c.parentId === null && !c.resolved).length)

export async function loadComments(threadId: string | null, docId: number | null) {
  comments.value = threadId && docId ? await api.comments.list(threadId, docId) : []
}

/** Find `quote` inside root's text nodes, one Range per line of the quote. */
function rangesFor(root: HTMLElement, quote: string): Range[] {
  const nodes: { n: Text; start: number }[] = []
  let all = ''
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    nodes.push({ n, start: all.length })
    all += n.data
  }
  const at = (o: number) => {
    for (let i = nodes.length - 1; i >= 0; i--) if (o >= nodes[i].start) return { n: nodes[i].n, off: o - nodes[i].start }
    return null
  }
  const out: Range[] = []
  for (const piece of quote.split(/\n+/).map((p) => p.trim()).filter(Boolean)) {
    const i = all.indexOf(piece)
    if (i < 0) continue
    const a = at(i)
    const b = at(i + piece.length - 1)
    if (!a || !b) continue
    const r = document.createRange()
    r.setStart(a.n, a.off)
    r.setEnd(b.n, b.off + 1)
    out.push(r)
  }
  return out
}

/** Floating "Comment" button on a text selection, a composer, and highlights for open threads. */
export function CommentsLayer({ id, doc, root, wrap }: { id: string | null; doc: number | null; root: RefObject<HTMLElement | null>; wrap: RefObject<HTMLElement | null> }) {
  const [sel, setSel] = useState<{ quote: string; x: number; y: number } | null>(null)
  const [composing, setComposing] = useState(false)
  const [text, setText] = useState('')
  const [ask, setAsk] = useState(true) // on by default: Mempengy responds and adjusts the document
  const parentBusy = !!id && ['running', 'approval'].includes(stateOf(id).status)

  // Highlights follow the document as it is edited and as threads open or resolve.
  useEffect(() => {
    const css = (CSS as any).highlights as Map<string, any> | undefined
    const el = root.current
    if (!css || !el) return
    let t: number | undefined
    const paint = () => {
      const open = comments.value.filter((c) => c.parentId === null && !c.resolved)
      const norm = open.filter((c) => c.id !== focusedComment.value).flatMap((c) => rangesFor(el, c.quote))
      const foc = open.filter((c) => c.id === focusedComment.value).flatMap((c) => rangesFor(el, c.quote))
      css.set('comment', new (window as any).Highlight(...norm))
      css.set('comment-focus', new (window as any).Highlight(...foc))
    }
    paint()
    const mo = new MutationObserver(() => {
      clearTimeout(t)
      t = window.setTimeout(paint, 150)
    })
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      mo.disconnect()
      clearTimeout(t)
      css.delete('comment')
      css.delete('comment-focus')
    }
  }, [comments.value, focusedComment.value, id])

  // Track the selection inside the editor.
  useEffect(() => {
    const read = () => {
      if (composing) return
      const s = window.getSelection()
      const el = root.current
      const w = wrap.current
      if (!s || s.isCollapsed || !el || !w || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return setSel(null)
      const quote = s.toString().trim()
      if (!quote) return setSel(null)
      const r = s.getRangeAt(0).getBoundingClientRect()
      const b = w.getBoundingClientRect()
      setSel({ quote, x: Math.min(Math.max(r.left + r.width / 2 - b.left, 164), Math.max(b.width - 164, 164)), y: Math.min(Math.max(r.bottom - b.top + 8, 44), Math.max(b.height - 52, 44)) })
    }
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [composing, id])

  const close = () => {
    setComposing(false)
    setText('')
    setSel(null)
  }
  const add = async () => {
    if (!id || !doc || !sel || !text.trim()) return
    const c = await api.comments.add(id, doc, sel.quote, text.trim())
    mentionMembersInComment(id, c.id, text.trim())
    await loadComments(id, doc)
    commentsOpen.value = true
    focusedComment.value = c.id
    close()
    if (ask && (stateOf(id).status === 'running' || stateOf(id).status === 'approval')) notice.value = `Comment saved. ${personaName()} is busy, so ask again when it finishes.`
    else if (ask) void sendMessage(`Please address my comment #${c.id} on "${sel.quote.slice(0, 200)}": ${c.body}`)
  }

  const selPresence = useAnimatedPresence(!!sel)
  const lastSel = useRef(sel)
  if (sel) lastSel.current = sel
  const shownSel = sel ?? lastSel.current

  if (!selPresence.mounted || !shownSel) return null
  return (
    <div class="pointer-events-none absolute inset-x-0 top-0 z-30" style={{ transform: `translateY(${shownSel.y}px)` }}>
      <div class="absolute" style={{ left: shownSel.x, transform: 'translateX(-50%)' }}>
        {!composing ? (
          <div
            data-state={selPresence.state}
            data-side="top"
            onAnimationEnd={selPresence.onAnimationEnd}
            class="popover-motion pointer-events-auto flex items-center rounded-lg border bg-popover p-0.5 text-xs font-medium shadow-lg"
          >
            <button class="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent" onMouseDown={(e) => e.preventDefault()} onClick={() => setComposing(true)}>
              <MessageSquarePlus size={13} /> Comment
            </button>
            <span class="mx-0.5 h-4 w-px bg-border" />
            <button
              class="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                addQuote(shownSel.quote, docList.value.find((d) => d.id === doc)?.title)
                window.getSelection()?.removeAllRanges()
                setSel(null)
              }}
            >
              <Quote size={13} /> Quote
            </button>
            <span class="mx-0.5 h-4 w-px bg-border" />
            <button
              disabled={parentBusy}
              title={parentBusy ? 'Wait for the main chat to finish first' : 'Start a side chat from this passage'}
              class="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-accent disabled:opacity-40"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const title = docList.value.find((d) => d.id === doc)?.title ?? 'Document'
                if (id) void createSideChat(id, { type: 'doc', label: title, quote: shownSel.quote })
                window.getSelection()?.removeAllRanges()
                setSel(null)
              }}
            >
              <MessageSquarePlus size={13} /> Side chat
            </button>
          </div>
        ) : (
          <div
            data-state={selPresence.state}
            data-side="top"
            onAnimationEnd={selPresence.onAnimationEnd}
            class="popover-motion pointer-events-auto w-80 rounded-lg border bg-popover p-2 shadow-lg"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div class="mb-1.5 line-clamp-2 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{shownSel.quote}</div>
            <textarea
              autoFocus
              rows={3}
              value={text}
              placeholder="Add a comment…"
              class="w-full resize-none rounded-md border bg-background p-2 text-[13px] caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-white/25"
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') close()
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void add()
              }}
            />
            <div class="mt-1.5 flex items-center gap-1.5">
              <label class="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted-foreground">
                <Checkbox checked={ask} onChange={(e) => setAsk((e.target as HTMLInputElement).checked)} />
                <Sparkles size={11} class="shrink-0" />
                <span class="truncate">Ask {personaName()} to respond</span>
              </label>
              <Button variant="ghost" size="sm" onClick={close}>Cancel</Button>
              <Button size="sm" disabled={!text.trim()} onClick={() => void add()}>Comment</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Slide-over list of threads. Click one to jump to and emphasise its passage. */
export function CommentsPanel({ id, doc, root, onJump, empty = 'Select text in the document to leave a comment.' }: { id: string | null; doc: number | null; root?: RefObject<HTMLElement | null>; onJump?: (c: Comment) => void; empty?: string }) {
  const [showResolved, setShowResolved] = useState(false)
  const all = comments.value
  const { threads, resolvedN, repliesByParent } = useMemo(() => {
    const replies = new Map<number, Comment[]>()
    const top: Comment[] = []
    let resolved = 0
    for (const c of all) {
      if (c.parentId === null) {
        if (c.resolved) resolved++
        if (showResolved || !c.resolved) top.push(c)
      } else {
        const list = replies.get(c.parentId) ?? []
        list.push(c)
        replies.set(c.parentId, list)
      }
    }
    return { threads: top, resolvedN: resolved, repliesByParent: replies }
  }, [all, showResolved])
  const foundById = useMemo(() => {
    const map = new Map<number, boolean>()
    if (!root) return map
    const el = root.current
    for (const t of threads) map.set(t.id, !!el && rangesFor(el, t.quote).length > 0)
    return map
  }, [threads, root?.current])
  const reload = () => loadComments(id, doc)

  const jump = (c: Comment) => {
    focusedComment.value = c.id
    if (onJump) return onJump(c)
    const el = root?.current
    const r = el && rangesFor(el, c.quote)[0]
    ;(r?.startContainer.parentElement as HTMLElement | undefined)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  if (!commentsOpen.value) return null
  return (
    <div class="enter-soft absolute inset-y-0 right-0 z-[45] flex w-72 flex-col border-l bg-popover shadow-xl">
      <div class="flex h-10 shrink-0 items-center justify-between border-b px-3">
        <span class="text-xs font-medium">Comments</span>
        <Button variant="ghost" size="icon" onClick={() => (commentsOpen.value = false)}><X size={14} /></Button>
      </div>
      <div class="scroll-y min-h-0 flex-1 space-y-2 p-2">
        {threads.length === 0 && <div class="px-2 py-6 text-center text-xs text-muted-foreground">{empty}</div>}
        {threads.map((t) => {
          const replies = repliesByParent.get(t.id) ?? []
          const found = !root || (foundById.get(t.id) ?? false)
          return (
            <div
              key={t.id}
              class={cn('rounded-lg border bg-card p-2 transition-colors', focusedComment.value === t.id && 'border-primary/60', t.resolved && 'opacity-60')}
              onClick={() => jump(t)}
            >
              <div class={cn('mb-1.5 line-clamp-2 border-l-2 pl-2 text-[11px] text-muted-foreground', found ? 'border-warning' : 'border-border line-through')}>{t.quote}</div>
              {[t, ...replies].map((c) => (
                <div key={c.id} class="mb-1.5">
                  <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span class={cn('flex items-center gap-1 font-medium', c.author !== 'user' && c.author === 'persona' ? 'text-primary' : 'text-foreground')} style={c.author.startsWith('member:') ? { color: memberLook(c.author).color } : undefined}>{c.author === 'persona' && <Sparkles size={11} aria-hidden />}{c.author.startsWith('member:') && <MemberAvatar initials={memberLook(c.author).initials} color={memberLook(c.author).color} size={16} avatar={memberLook(c.author).avatar} />}{actorName(c.author)}</span>
                    <span>{when(c.createdAt)}</span>
                  </div>
                  <div class="select-text whitespace-pre-wrap text-[13px]">{c.body}</div>
                </div>
              ))}
              <Reply id={id} parent={t.id} onDone={reload} />
              <div class="mt-1 flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                <Button variant="ghost" size="sm" onClick={async () => (await api.comments.resolve(id!, t.id, !t.resolved), reload())}>
                  {t.resolved ? <><Undo2 size={12} /> Reopen</> : <><Check size={12} /> Resolve</>}
                </Button>
                <Button variant="ghost" size="icon" onClick={async () => (await api.comments.delete(id!, t.id), reload())}><Trash2 size={12} /></Button>
              </div>
            </div>
          )
        })}
        {resolvedN > 0 && (
          <button class="w-full py-1 text-center text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setShowResolved(!showResolved)}>
            {showResolved ? 'Hide' : 'Show'} {resolvedN} resolved
          </button>
        )}
      </div>
    </div>
  )
}

function Reply({ id, parent, onDone }: { id: string | null; parent: number; onDone: () => void }) {
  const [v, setV] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  const go = async () => {
    if (!id || !v.trim()) return
    await api.comments.reply(id, parent, v.trim())
    mentionMembersInComment(id, parent, v.trim())
    setV('')
    onDone()
  }
  return (
    <div class="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <Input
        ref={ref}
        value={v}
        placeholder="Reply…"
        class="h-7 min-w-0 flex-1 bg-background px-2 text-xs"
        onInput={(e) => setV((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && void go()}
      />
      <Button variant="ghost" size="icon" disabled={!v.trim()} onClick={() => void go()}><Send size={12} /></Button>
    </div>
  )
}
