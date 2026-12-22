import { useEffect, useRef } from 'preact/hooks'
import { Hourglass, MessageCircle, Square } from 'lucide-preact'
import { huddle, memberNames } from '../state'
import { ensureLoaded, stateOf, stopThread } from '@/agent'
import { activeId, personaName } from '@/state'
import { memberActor } from '../../../../shared/actor'
import { moderatorBlocks } from '../../../../shared/huddle/lines'
import { shouldShowInitialThinking, thinkingStartedAt } from '../../../../shared/transcript'
import { ThinkingRow } from '../../components/chat/ThinkingRow'
import { draftLabel, toolDrafts, tokensLabel } from '@/tool-drafts'
import { useElapsed } from '../../components/chat/use-elapsed'
import { Blocks } from '../../components/chat/Blocks'
import { Calm } from '../../components/chat/enter'
import { AskPanel } from '../../components/chat/ask'
import { Button } from '../../components/ui/button'
import { useStickToBottom } from '../../components/ui/motion'
import { memberLook, personaLook } from './HuddleMessages'
import { WorkLogHeader, type WorkLogState } from './WorkLogHeader'

/**
 * What an expert thought and did during the huddle, drawn like a subagent's trace. Without a `memberId` it is the moderator's:
 * the chat itself shows only what it said, and the trace is read-only. For an expert it is its own thread, and a bar under it stops it while it runs.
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
  // Before the model's first words arrive the log has nothing to draw; say so, with how long it has waited, instead of a blank pane.
  const waiting = working && shouldShowInitialThinking(st)
  // An expert between runs is not stuck: it is idle until someone writes to it, or queued behind another expert.
  const idleWait = memberId && !running && live && (member?.status === 'idle' || member?.status === 'queued') ? member.status : null
  const pendingAsk = memberId ? [...st.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending') : undefined
  const { ref, follow } = useStickToBottom<HTMLDivElement>()
  const calm = useRef(-1)
  if (calm.current < 0) calm.current = blocks.length ? blocks[blocks.length - 1].id : 0
  const last = blocks[blocks.length - 1]
  const grown = last?.kind === 'thought' ? last.text.length : last?.kind === 'tool' ? (last.output?.length ?? 0) : 0
  useEffect(() => follow?.(), [blocks.length, grown])
  return (
    <div class="flex h-full flex-col">
      <WorkLogHeader look={{ ...look, name }} role={memberId ? 'Expert' : 'Moderator'} line={line} state={state} />
      <div ref={ref} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={working ? calm.current : Infinity}>
          <div class="flex flex-col gap-4 px-6 py-5">
            {blocks.length === 0 && !waiting && !idleWait && <div class="text-xs text-muted-foreground">Nothing yet. When {name} thinks or uses a tool during a huddle, it shows here.</div>}
            <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} threadId={memberId} workLog />
            {idleWait === 'idle' && <WaitLine icon={<MessageCircle size={14} />} title="Waiting for a message" note={`${name} is idle and wakes when the facilitator or another expert writes to it.`} />}
            {idleWait === 'queued' && <WaitLine icon={<Hourglass size={14} />} title="Next in line" note={`Another expert is working. ${name} starts as soon as it finishes.`} />}
            {waiting && <ModelWait threadId={threadId} compacting={!!st.compacting} startedAt={thinkingStartedAt(st)} />}
          </div>
        </Calm.Provider>
      </div>
      {memberId && pendingAsk && pendingAsk.kind === 'ask' && <div class="shrink-0 px-3"><AskPanel b={pendingAsk} threadId={memberId} /></div>}
      {memberId && member && running && <StopBar memberId={memberId} name={name} />}
    </div>
  )
}

/** Stops a running expert. There is no box to tell it something: the user steers a huddle from the floor. */
function StopBar({ memberId, name }: { memberId: string; name: string }) {
  return (
    <div class="flex shrink-0 items-center justify-between border-t px-4 py-2">
      <span class="text-[11px] text-muted-foreground">{name} is working. You can steer the huddle from the floor.</span>
      <Button size="sm" variant="outline" title={`Stop ${name}`} onClick={() => void stopThread(memberId)}><Square size={12} /> Stop</Button>
    </div>
  )
}

/** A line for an expert that is waiting on someone else, not working. */
function WaitLine({ icon, title, note }: { icon: preact.ComponentChildren; title: string; note: string }) {
  return (
    <div class="flex items-start gap-2 rounded-md border border-dashed px-3 py-2 text-muted-foreground">
      <span class="mt-0.5 shrink-0 opacity-70">{icon}</span>
      <div class="min-w-0">
        <div class="text-xs font-medium text-foreground/80">{title}</div>
        <div class="text-xs">{note}</div>
      </div>
    </div>
  )
}

/** The request is with the model, not with a person: nobody else is being waited for. A long silence is worth saying, since it can mean a stuck call. */
function ModelWait({ threadId, compacting, startedAt }: { threadId: string | null; compacting: boolean; startedAt?: number }) {
  const secs = useElapsed(startedAt ?? Date.now(), true)
  // What the model is writing into a tool call is the one thing streaming before its block exists.
  const draft = threadId ? toolDrafts.value[threadId] : undefined
  const label = draft ? draftLabel(threadId) ?? '' : compacting ? 'Summarizing the conversation' : secs >= 60 ? 'No reply from the model yet. It may be slow or stuck: Stop ends this run.' : 'Request sent to the model. Nothing has come back yet.'
  return <ThinkingRow label={label} startedAt={startedAt} meta={`${tokensLabel(draft?.chars ?? 0)} streamed`} />
}
