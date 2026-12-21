import { ArrowRight, Square } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { threads } from '@/state'
import { ensureLoaded, sendThreadMessage, stateOf, states, stopThread } from '@/agent'
import type { SideChatInfo } from '../../../../shared/ipc'
import { updateSideChatTitle } from '@/tabs'
import { Button } from '../ui/button'
import { Blocks } from '../chat/Blocks'
import { Calm } from '../chat/enter'
import { ThinkingRow } from '../chat/ThinkingRow'
import { AskPanel } from '../chat/ask'
import { useStickToBottom } from '../ui/motion'
import { withQuotes } from '@/quotes'
import { shouldShowInitialThinking, thinkingStartedAt, type Block } from '../../../../shared/transcript'
import { api } from '@/api'
import { huddle, memberNames } from '@/huddle-state'
import { memberActor } from '../../../../shared/actor'
import { memberLook } from '../huddle/HuddleMessages'
import { MemberAvatar } from '../huddle/MemberAvatar'

export function SideChatPane({ parentId, threadId }: { parentId: string; threadId: string }) {
  const [info, setInfo] = useState<SideChatInfo | null>(null)
  const [sourceLoaded, setSourceLoaded] = useState(false)
  const [draft, setDraft] = useState('')
  const { ref: scrollRef } = useStickToBottom<HTMLDivElement>()
  const st = stateOf(threadId)
  const loaded = states.value[threadId]
  const calm = useRef<{ id: string; seq: number | null }>({ id: threadId, seq: null })
  if (calm.current.id !== threadId) calm.current = { id: threadId, seq: null }
  if (calm.current.seq === null && loaded) calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq
  const running = st.status === 'running'
  const calmSeq = running ? (calm.current.seq ?? 0) : Infinity
  const row = info?.thread
  // A huddle member's thread: its messages go to the member, not to the facilitator.
  const member = huddle.value?.members.find((m) => m.threadId === threadId) ?? null
  const look = member ? memberLook(memberActor(threadId)) : null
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
  const thinking = shouldShowInitialThinking(st)
  const submit = () => {
    const question = draft.trim()
    if (!question || busy) return
    const first = !st.blocks.some((b) => b.kind === 'user')
    const message = first && source?.quote ? withQuotes(question, [{ text: source.quote, from: source.label }]) : question
    setDraft('')
    if (member) void api.huddle.tell(parentId, member.name, question)
    else void sendThreadMessage(threadId, message)
  }
  if (!sourceLoaded) return <div class="grid h-full place-items-center text-xs text-muted-foreground">Loading side chat…</div>
  if (!row && !member) return <div class="grid h-full place-items-center text-xs text-muted-foreground">This side chat is no longer available.</div>
  return (
    <div class="flex h-full flex-col">
      {member && look && (
        <div class="flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
          <MemberAvatar initials={look.initials} color={look.color} size={24} working={member.status === 'running'} avatar={look.avatar} />
          <span class="text-sm font-semibold" style={{ color: look.color }}>{member.name}</span>
          <span class="min-w-0 truncate text-xs text-muted-foreground">{member.doing || member.status}</span>
        </div>
      )}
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
          <Calm.Provider value={calmSeq}>
            <div class="flex flex-col gap-3 px-3 py-4">
              {st.blocks.length > 0 && <Blocks st={st} status={st.status} threadId={threadId} workLog={!!member || threadId in memberNames.value} />}
              {thinking && <ThinkingRow label={st.compacting ? 'Summarizing our conversation' : 'Working on it'} startedAt={thinkingStartedAt(st)} />}
            </div>
          </Calm.Provider>
        )}
      </div>
      {pendingAsk && <div class="shrink-0 px-3"><AskPanel b={pendingAsk} threadId={threadId} /></div>}
      <div class="shrink-0 border-t p-2.5">
        <div class="flex items-end gap-2 rounded-lg border bg-background p-2 transition-colors focus-within:border-foreground/25 dark:focus-within:border-white/20">
          <textarea
            rows={2}
            value={draft}
            placeholder={member ? `Tell ${member.name}…` : !sourceLoaded ? 'Loading side chat…' : busy ? 'Side chat is working…' : 'Ask a follow-up…'}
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
        <div class="mt-1 px-1 text-[11px] text-muted-foreground">Enter sends. Shift+Enter starts a new line.</div>
      </div>
    </div>
  )
}
