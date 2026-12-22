import { useEffect, useRef, useState } from 'preact/hooks'
import { ArrowRight, Square } from 'lucide-preact'
import { huddle, memberNames } from '../state'
import { ensureLoaded, stateOf, stopThread } from '@/agent'
import { activeId, personaName } from '@/state'
import { api } from '@/api'
import { memberActor } from '../../../../shared/actor'
import { moderatorBlocks } from '../../../../shared/huddle/lines'
import { shouldShowInitialThinking, thinkingStartedAt } from '../../../../shared/transcript'
import { draftLabel } from '@/tool-drafts'
import { Blocks } from '../../components/chat/Blocks'
import { Calm } from '../../components/chat/enter'
import { AskPanel } from '../../components/chat/ask'
import { ThinkingRow } from '../../components/chat/ThinkingRow'
import { Button } from '../../components/ui/button'
import { useStickToBottom } from '../../components/ui/motion'
import { memberLook, personaLook } from './HuddleMessages'
import { WorkLogHeader, type WorkLogState } from './WorkLogHeader'

/**
 * What an expert thought and did during the huddle, drawn like a subagent's trace. Without a `memberId` it is the moderator's:
 * the chat itself shows only what it said, and the trace is read-only. For an expert it is its own thread, and a box under it tells the expert something.
 */
export function ExpertTrace({ memberId }: { memberId?: string }) {
  const parentId = activeId.value
  const threadId = memberId ?? parentId
  const st = stateOf(threadId)
  useEffect(() => { if (memberId) void ensureLoaded(memberId) }, [memberId])
  const member = memberId ? huddle.value?.members.find((m) => m.threadId === memberId) ?? null : null
  const blocks = memberId ? st.blocks : moderatorBlocks(st.blocks)
  const live = huddle.value?.status !== 'paused'
  const running = st.status === 'running' || st.status === 'approval'
  const working = memberId ? member?.status === 'running' || member?.status === 'queued' || (running && live) : st.status === 'running' && live
  const look = memberId ? memberLook(memberActor(memberId)) : personaLook()
  const name = memberId ? memberNames.value[memberId] ?? member?.name ?? look.name : personaName()
  const state: WorkLogState = working ? 'working' : member?.status === 'done' ? 'done' : member?.status === 'blocked' ? 'blocked' : 'idle'
  const line = memberId
    ? member && (member.status === 'done' || member.status === 'blocked') ? member.note || 'Finished' : member?.doing || 'Thinking and tool calls during the huddle'
    : 'Thinking and tool calls during the huddle'
  const writing = draftLabel(threadId)
  const thinking = shouldShowInitialThinking(st)
  const pendingAsk = memberId ? [...st.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending') : undefined
  const { ref, follow } = useStickToBottom<HTMLDivElement>()
  const calm = useRef(-1)
  if (calm.current < 0) calm.current = blocks.length ? blocks[blocks.length - 1].id : 0
  useEffect(() => follow?.(), [blocks.length])
  return (
    <div class="flex h-full flex-col">
      <WorkLogHeader look={{ ...look, name }} role={memberId ? 'Expert' : 'Moderator'} line={line} state={state} />
      <div ref={ref} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={working ? calm.current : Infinity}>
          <div class="flex flex-col gap-4 px-6 py-5">
            {blocks.length === 0 && !thinking && <div class="text-xs text-muted-foreground">Nothing yet. When {name} thinks or uses a tool during a huddle, it shows here.</div>}
            <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} threadId={memberId} workLog />
            {(thinking || (memberId && running && writing)) && <ThinkingRow label={st.compacting ? 'Summarizing our conversation' : writing ?? 'Working on it'} startedAt={writing && !thinking ? undefined : thinkingStartedAt(st)} />}
          </div>
        </Calm.Provider>
      </div>
      {memberId && pendingAsk && pendingAsk.kind === 'ask' && <div class="shrink-0 px-3"><AskPanel b={pendingAsk} threadId={memberId} /></div>}
      {memberId && member && parentId && <TellBox parentId={parentId} memberId={memberId} name={name} busy={running} />}
    </div>
  )
}

/** A line to the expert, which reaches it at its next step. */
function TellBox({ parentId, memberId, name, busy }: { parentId: string; memberId: string; name: string; busy: boolean }) {
  const [draft, setDraft] = useState('')
  const send = () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    void api.huddle.tell(parentId, name, text)
  }
  return (
    <div class="shrink-0 border-t p-2.5">
      <div class="flex items-end gap-2 rounded-lg border bg-background p-2 transition-colors focus-within:border-foreground/25 dark:focus-within:border-white/20">
        <textarea
          rows={2}
          value={draft}
          placeholder={`Tell ${name}…`}
          class="max-h-36 min-h-10 flex-1 resize-none bg-transparent px-1 py-1 text-[13px] outline-none placeholder:text-muted-foreground"
          onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send() }
          }}
        />
        {busy && !draft.trim() ? (
          <Button size="icon" variant="outline" title={`Stop ${name}`} onClick={() => void stopThread(memberId)}><Square size={12} /></Button>
        ) : (
          <Button size="icon" disabled={!draft.trim()} title="Send" onClick={send}><ArrowRight size={14} /></Button>
        )}
      </div>
      <div class="mt-1 px-1 text-[11px] text-muted-foreground">Enter sends. Shift+Enter starts a new line.</div>
    </div>
  )
}
