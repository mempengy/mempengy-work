import { useEffect, useRef } from 'preact/hooks';
import { Square } from 'lucide-preact';
import { huddle, memberNames } from '../state';
import { ensureLoaded, stateOf, stopThread, states } from '@/agent';
import { activeId, personaName } from '@/state';
import { memberActor } from '../../../../shared/actor';
import { moderatorBlocks } from '../../../../shared/huddle/lines';
import { shouldShowInitialThinking, thinkingStartedAt } from '../../../../shared/transcript';
import { Queue, Waiting } from '../../../../themes/active-visuals';
import { ThinkingRow } from '../../components/chat/ThinkingRow';
import { draftLabel, modelStatus } from '@/tool-drafts';
import { Blocks } from '../../components/chat/Blocks';
import { ReportCard, RunTrace } from '../../components/chat/RunTrace';
import { AskPanel } from '../../components/chat/ask';
import { Button } from '../../components/ui/button';
import { memberLook, personaLook } from './huddle-messages';
import { WorkLogHeader, type WorkLogState } from './WorkLogHeader';
import { copy } from '../../../../themes/active';

/**
 * What an expert thought and did during Huddle, drawn like a subagent's trace. Without a `memberId` it is the moderator's:
 * the chat itself shows only what it said, and the trace is read-only. For an expert it is its own thread, and a bar under it stops it while it runs.
 */
export function ExpertTrace({ memberId }: { memberId?: string }) {
  const parentId = activeId.value;
  const threadId = memberId ?? parentId;
  const st = stateOf(threadId);
  useEffect(() => {
    if (memberId) {
      void ensureLoaded(memberId);
    }
  }, [memberId]);
  const member = memberId ? (huddle.value?.members.find((m) => m.threadId === memberId) ?? null) : null;
  const blocks = memberId ? st.blocks : moderatorBlocks(st.blocks);
  const live = huddle.value?.status !== 'paused';
  const running = st.status === 'running' || st.status === 'approval';
  const working = memberId ? member?.status === 'running' || member?.status === 'queued' || (running && live) : st.status === 'running' && live;
  const look = memberId ? memberLook(memberActor(memberId)) : personaLook();
  const name = memberId ? (memberNames.value[memberId] ?? member?.name ?? look.name) : personaName();
  const state: WorkLogState = working ? 'working' : member?.status === 'done' ? 'done' : member?.status === 'blocked' ? 'blocked' : 'idle';
  const line = memberId
    ? member && (member.status === 'done' || member.status === 'blocked')
      ? member.note || copy.common.finished
      : member?.doing || copy.huddle.trace.label
    : copy.huddle.trace.label;
  // Before the model's first words arrive the log has nothing to draw; say so, with how long it has waited, instead of a blank pane.
  const waiting = working && shouldShowInitialThinking(st);
  // An expert between runs is not stuck: it is idle until someone writes to it, or queued behind another expert.
  const idleWait = memberId && !running && live && (member?.status === 'idle' || member?.status === 'queued') ? member.status : null;
  const pendingAsk = memberId ? [...st.blocks].reverse().find((b) => b.kind === 'ask' && b.status === 'pending') : undefined;
  const calm = useRef(-1);
  if (calm.current < 0) {
    calm.current = blocks.length ? blocks[blocks.length - 1].id : 0;
  }

  const last = blocks[blocks.length - 1];
  const grown = last?.kind === 'thought' ? last.text.length : last?.kind === 'tool' ? (last.output?.length ?? 0) : 0;
  const reported = !working && member && (member.status === 'done' || member.status === 'blocked') ? member.note : '';
  const bottom = (
    <>
      {memberId && pendingAsk && pendingAsk.kind === 'ask' && (
        <div class="shrink-0 px-3">
          <AskPanel b={pendingAsk} threadId={memberId} />
        </div>
      )}
      {memberId && member && running && <StopBar memberId={memberId} name={name} />}
    </>
  );

  return (
    <RunTrace
      header={<WorkLogHeader look={{ ...look, name }} role={memberId ? 'Expert' : 'Moderator'} line={line} state={state} />}
      calm={working ? calm.current : Infinity}
      follow={[blocks.length, grown]}
      ready={!!states.value[threadId ?? '']}
      bottom={bottom}
    >
      {(ref) => (
        <>
          {blocks.length === 0 && !waiting && !idleWait && <div class="text-xs text-muted-foreground">{copy.huddle.trace.empty(name)}</div>}
          <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} threadId={memberId} huddleLines />
          {idleWait === 'idle' && <ThinkingRow icon={<Waiting />} label={copy.huddle.trace.waiting(name)} />}
          {idleWait === 'queued' && <ThinkingRow icon={<Queue />} label={copy.huddle.queue.nextInLine(name)} />}
          {waiting && <ModelWait threadId={threadId} compacting={!!st.compacting} startedAt={thinkingStartedAt(st)} />}
          {reported && <ReportCard text={reported} />}
        </>
      )}
    </RunTrace>
  );
}

/** Stops a running expert. There is no box to tell it something: the user steers a huddle from the floor. */
function StopBar({ memberId, name }: { memberId: string; name: string }) {
  return (
    <div class="flex shrink-0 items-center justify-between border-t px-4 py-2">
      <span class="text-[11px] text-muted-foreground">{copy.huddle.trace.working(name)}</span>
      <Button size="sm" variant="outline" title={copy.huddle.trace.stopNamed(name)} onClick={() => void stopThread(memberId)}>
        <Square size={12} />
        {copy.common.stopInline}
      </Button>
    </div>
  );
}

/** The same waiting line as the main chat. A provider retry or failure is worth saying, since it explains a long wait. */
function ModelWait({ threadId, compacting, startedAt }: { threadId: string | null; compacting: boolean; startedAt?: number }) {
  const writing = draftLabel(threadId);
  const ms = threadId ? modelStatus.value[threadId] : undefined;
  const problem = ms?.phase === 'retry' ? copy.huddle.trace.retry(ms.detail) : ms?.phase === 'failed' ? copy.huddle.trace.failed(ms.detail) : undefined;

  return (
    <ThinkingRow
      label={compacting ? copy.chat.status.summarizing : (problem ?? writing ?? copy.chat.status.working)}
      startedAt={writing && !problem ? undefined : startedAt}
    />
  );
}
