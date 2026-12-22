import { useEffect, useRef } from 'preact/hooks'
import { Square } from 'lucide-preact'
import { huddle, memberNames } from '../state'
import { ensureLoaded, stateOf, stopThread, states } from '@/agent'
import { activeId, personaName } from '@/state'
import { memberActor } from '../../../../shared/actor'
import { moderatorBlocks } from '../../../../shared/huddle/lines'
import { shouldShowInitialThinking, thinkingStartedAt } from '../../../../shared/transcript'
import { QueuePenguins } from '../../components/chat/QueuePenguins'
import { WaitingPenguin } from '../../components/chat/WaitingPenguin'
import { ThinkingRow } from '../../components/chat/ThinkingRow'
import { draftLabel, modelStatus } from '@/tool-drafts'
import { Blocks } from '../../components/chat/Blocks'
import { ReportCard, RunTrace } from '../../components/chat/RunTrace'
import { AskPanel } from '../../components/chat/ask'
import { Button } from '../../components/ui/button'
import { memberLook, personaLook } from './HuddleMessages'
import { WorkLogHeader, type WorkLogState } from './WorkLogHeader'

/**
 * What an expert thought and did during Huddle, drawn like a subagent's trace. Without a `memberId` it is the moderator's:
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
    ? member && (member.status === 'done' || member.status === 'blocked') ? member.note || 'Finished' : member?.doing || 'Thinking and tool calls during Huddle'
    : 'Thinking and tool calls during Huddle'
  // Before the model's first words arrive the log has nothing to draw; say so, with how long it has waited, instead of a blank pane.
  const waiting = working && shouldShowInitialThinking(st)
  // An expert between runs is not stuck: it is idle until someone writes to it, or queued behind another expert.
  const idleWait = memberId && !running && live && (member?.status === 'idle' || member?.status === 'queued') ? member.status : null
  const pendingAsk = memberId ? [...st.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending') : undefined
  const calm = useRef(-1)
  if (calm.current < 0) calm.current = blocks.length ? blocks[blocks.length - 1].id : 0
  const last = blocks[blocks.length - 1]
  const grown = last?.kind === 'thought' ? last.text.length : last?.kind === 'tool' ? (last.output?.length ?? 0) : 0
  const reported = !working && member && (member.status === 'done' || member.status === 'blocked') ? member.note : ''
  const bottom = (
    <>
      {memberId && pendingAsk && pendingAsk.kind === 'ask' && <div class="shrink-0 px-3"><AskPanel b={pendingAsk} threadId={memberId} /></div>}
      {memberId && member && running && <StopBar memberId={memberId} name={name} />}
    </>
  )
  return (
    <RunTrace header={<WorkLogHeader look={{ ...look, name }} role={memberId ? 'Expert' : 'Moderator'} line={line} state={state} />} calm={working ? calm.current : Infinity} follow={[blocks.length, grown]} ready={!!states.value[threadId ?? '']} bottom={bottom}>
      {(ref) => (
        <>
          {blocks.length === 0 && !waiting && !idleWait && <div class="text-xs text-muted-foreground">Nothing yet. When {name} thinks or uses a tool during Huddle, it shows here.</div>}
          <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} threadId={memberId} huddleLines />
          {idleWait === 'idle' && <ThinkingRow icon={<WaitingPenguin />} label={`${name} is waiting for a message`} />}
          {idleWait === 'queued' && <ThinkingRow icon={<QueuePenguins />} label={`Next in line: ${name} starts when the working expert finishes`} />}
          {waiting && <ModelWait threadId={threadId} compacting={!!st.compacting} startedAt={thinkingStartedAt(st)} />}
          {reported && <ReportCard text={reported} />}
        </>
      )}
    </RunTrace>
  )
}

/** Stops a running expert. There is no box to tell it something: the user steers a huddle from the floor. */
function StopBar({ memberId, name }: { memberId: string; name: string }) {
  return (
    <div class="flex shrink-0 items-center justify-between border-t px-4 py-2">
      <span class="text-[11px] text-muted-foreground">{name} is working. You can steer Huddle from the chat.</span>
      <Button size="sm" variant="outline" title={`Stop ${name}`} onClick={() => void stopThread(memberId)}><Square size={12} /> Stop</Button>
    </div>
  )
}

/** The same waiting line as the main chat. A provider retry or failure is worth saying, since it explains a long wait. */
function ModelWait({ threadId, compacting, startedAt }: { threadId: string | null; compacting: boolean; startedAt?: number }) {
  const writing = draftLabel(threadId)
  const ms = threadId ? modelStatus.value[threadId] : undefined
  const problem = ms?.phase === 'retry' ? `The provider asked for a retry${ms.detail ? `: ${ms.detail}` : ''}` : ms?.phase === 'failed' ? `The model call failed${ms.detail ? `: ${ms.detail}` : ''}` : undefined
  return <ThinkingRow label={compacting ? 'Summarizing our conversation' : problem ?? writing ?? 'Working on it'} startedAt={writing && !problem ? undefined : startedAt} />
}
