import { useEffect, useRef } from 'preact/hooks';
import { Square } from 'lucide-preact';
import { huddleOf, memberNamesOf } from '../state';
import { ensureLoaded, loadedStateOf, stateOf, stopThread } from '@/agent';
import { personaName } from '@/state';
import { agentActor } from '../../../../src/shared/actor';
import { moderatorBlocks } from '../../common/lines';
import { isPlanApproval, shouldShowInitialThinking, thinkingStartedAt, type Status, type TState } from '../../../../src/shared/transcript';
import type { HuddleMemberInfo } from '../../common/types';
import { Queue, Waiting } from '../../../../src/themes/active-visuals';
import { ThinkingRow } from '../../../../src/renderer/src/components/chat/ThinkingRow';
import { modelStatus } from '@/tool-drafts';
import { draftLabel, draftOf } from '../../../../src/renderer/src/components/chat/draft-words';
import { WorkingRow } from '../../../../src/renderer/src/components/chat/WorkingRow';
import { Blocks } from '../../../../src/renderer/src/components/chat/Blocks';
import { ReportCard, RunTrace } from '../../../../src/renderer/src/components/chat/RunTrace';
import { AskPanel } from '../../../../src/renderer/src/components/chat/ask-panel';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { agentLook, personaLook } from '../../../../src/renderer/src/actors/looks';
import { WorkLogHeader, type WorkLogState } from './WorkLogHeader';
import { copy } from '../../../../src/themes/active';
import { usePaneThreadId } from '@/pane-context';
import { huddleClient } from '../client';
import { huddleCopy } from '../../copy';

type Member = HuddleMemberInfo | null | undefined;

const isFinished = (member: Member) => member?.status === 'done' || member?.status === 'blocked';

/** Whether the log's owner is at work: the expert's own turn, or the chat's run for the moderator. */
interface Working {
  memberId: string | undefined;
  member: Member;
  running: boolean;
  status: Status;
  isPaused: boolean;
}

function isWorking({ memberId, member, running, status, isPaused }: Working): boolean {
  const live = !isPaused;
  if (!memberId) {
    return status === 'running' && live;
  }

  return member?.status === 'running' || member?.status === 'queued' || (running && live);
}

/** An expert between runs is not stuck: it is idle until someone writes to it, or queued behind another expert. */
function idleWaitOf(member: Member, running: boolean, isPaused: boolean) {
  if (running || isPaused) {
    return null;
  }

  return member?.status === 'idle' || member?.status === 'queued' ? member.status : null;
}

function logStateOf(working: boolean, member: Member, compacting?: boolean): WorkLogState {
  if (working) {
    return compacting ? 'summarizing' : 'working';
  }

  return member?.status === 'done' || member?.status === 'blocked' ? member.status : 'idle';
}

/** The line under the name: what an expert is doing, or the note it finished with. */
function headLineOf(member: Member): string {
  if (member && isFinished(member)) {
    return member.note || copy.common.finished;
  }

  return member?.doing || huddleCopy.trace.label;
}

function identityOf(memberId: string | undefined, member: Member, chatId: string | null) {
  if (!memberId) {
    return { look: personaLook(), name: personaName() };
  }

  const look = agentLook(agentActor(memberId));

  return { look, name: memberNamesOf(chatId)[memberId] ?? member?.name ?? look.name };
}

/** The thread the log shows: the expert's own, or the moderator's lines from the chat. */
function useExpertLog(memberId: string | undefined) {
  const parentId = usePaneThreadId();
  const threadId = memberId ?? parentId;
  const st = stateOf(threadId);
  const huddle = huddleOf(parentId);
  useEffect(() => {
    if (memberId) {
      void ensureLoaded(memberId);
    }
  }, [memberId]);
  const member = memberId ? (huddle?.members.find((item) => item.threadId === memberId) ?? null) : null;
  const blocks = memberId ? st.blocks : moderatorBlocks(st.blocks);
  const running = st.status === 'running' || st.status === 'approval';
  const isPaused = huddle?.status === 'paused';
  const working = isWorking({ memberId, member, running, status: st.status, isPaused });
  const calm = useRef(-1);
  if (calm.current < 0) {
    calm.current = blocks.length ? blocks[blocks.length - 1].id : 0;
  }

  return { threadId, parentId, isPaused, st, member, blocks, running, working, calm: working ? calm.current : Infinity };
}

/**
 * What an expert thought and did during Huddle, drawn like a subagent's trace. Without a `memberId` it is the moderator's:
 * the chat itself shows only what it said, and the trace is read-only. For an expert it is its own thread, and a bar under it stops it while it runs.
 */
export function ExpertTrace({ memberId }: { memberId?: string }) {
  const { threadId, parentId, isPaused, st, member, blocks, running, working, calm } = useExpertLog(memberId);
  const { look, name } = identityOf(memberId, member, parentId);
  // Before the model's first words arrive the log has nothing to draw; say so, with how long it has waited, instead of a blank pane.
  const waiting = working && shouldShowInitialThinking(st);
  const idleWait = memberId ? idleWaitOf(member, running, isPaused) : null;
  const reported = !working && member && isFinished(member) ? member.note : '';

  return (
    <RunTrace
      header={
        <WorkLogHeader
          look={{ ...look, name }}
          role={memberId ? 'Expert' : 'Moderator'}
          line={memberId ? headLineOf(member) : huddleCopy.trace.label}
          state={logStateOf(working, member, st.compacting)}
          usage={st.usage}
        />
      }
      calm={calm}
      ready={!!loadedStateOf(threadId ?? null)}
      bottom={<LogFooter memberId={memberId} st={st} canStop={running} name={name} />}
    >
      {(ref) => (
        <>
          {blocks.length === 0 && !waiting && !idleWait && <div class="text-xs text-muted-foreground">{huddleCopy.trace.empty(name)}</div>}
          <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} threadId={memberId} keepsLines />
          {idleWait === 'idle' && <ThinkingRow icon={<Waiting />} label={huddleCopy.trace.waiting(name)} />}
          {idleWait === 'queued' && <ThinkingRow icon={<Queue />} label={huddleCopy.queue.waitingForTurn} />}
          {waiting && <ModelWait threadId={threadId} compacting={!!st.compacting} startedAt={thinkingStartedAt(st)} />}
          {reported && <ReportCard text={reported} />}
        </>
      )}
    </RunTrace>
  );
}

/** Under the log: the expert's open question, and the button that stops it. */
function LogFooter({ memberId, st, canStop, name }: { memberId: string | undefined; st: TState; canStop: boolean; name: string }) {
  if (!memberId) {
    return <></>;
  }

  const pendingAsk = [...st.blocks].reverse().find((block) => block.kind === 'ask' && block.status === 'pending');

  return (
    <>
      {pendingAsk?.kind === 'ask' && !isPlanApproval(pendingAsk) && (
        <div class="shrink-0 px-3">
          <AskPanel b={pendingAsk} threadId={memberId} />
        </div>
      )}
      {canStop && memberId && <StopBar memberId={memberId} name={name} />}
    </>
  );
}

/**
 * Stops a running expert. There is no box to tell it something: the user steers a huddle from the floor. With no huddle, the expert
 * answers a follow-up, and the chat's huddle service stops it, so that its queued questions do not start.
 */
function StopBar({ memberId, name }: { memberId: string; name: string }) {
  const threadId = usePaneThreadId();
  const isFollowUp = !huddleOf(threadId);
  const stop = () => void (isFollowUp && threadId ? huddleClient.stopFollowUp(threadId, memberId) : stopThread(memberId));

  return (
    <div class="flex shrink-0 items-center justify-between border-t px-4 py-2">
      <span class="text-[11px] text-muted-foreground">{isFollowUp ? huddleCopy.trace.answering(name) : huddleCopy.trace.working(name)}</span>
      <Button size="sm" variant="outline" title={huddleCopy.trace.stopNamed(name)} onClick={stop}>
        <Square size={12} />
        {copy.common.stopInline}
      </Button>
    </div>
  );
}

/** What to say when the provider is retrying or has failed. */
function problemText({ phase, detail }: { phase: string; detail?: string }): string | undefined {
  if (phase === 'retry') {
    return huddleCopy.trace.retry(detail);
  }

  return phase === 'failed' ? huddleCopy.trace.failed(detail) : undefined;
}

/** The same waiting line as the main chat. A provider retry or failure is worth saying, since it explains a long wait. */
function ModelWait({ threadId, compacting, startedAt }: { threadId: string | null; compacting: boolean; startedAt?: number }) {
  const draft = draftOf(threadId);
  const ms = threadId ? modelStatus.value[threadId] : undefined;
  const problem = ms && problemText(ms);

  if (compacting) {
    return <WorkingRow label={copy.chat.status.summarizing} startedAt={startedAt} />;
  }

  return <WorkingRow peek={problem ?? (draft && draftLabel(draft))} startedAt={startedAt} />;
}
