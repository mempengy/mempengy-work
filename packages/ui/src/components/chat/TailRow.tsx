import { isFeatureLive } from '@/chat-slots';
import { hasPendingBubbles, isAwaitingRun, isBeingSent } from '@/session-progress';
import { assertNever } from '@mempengy/shared/assert-never';
import { thinkingStartedAt, type TState } from '@mempengy/shared/transcript';
import { copy } from '@mempengy/themes/active';
import { ActivityGroup } from './activity-group';
import { ApprovalCard } from './ApprovalCard';
import { PlanApprovalCard } from './PlanApprovalCard';
import type { Tail } from './split-transcript';
import { draftLabel, draftOf } from './draft-words';
import { WorkingRow } from './WorkingRow';
import { workspaceStarting } from '@/tool-drafts';

interface ActiveWorking {
  label?: string;
  peek?: string;
  startedAt?: number;
  from?: number;
}

function statusWorkingRow(id: string | null, st: TState): ActiveWorking {
  if (st.compacting) {
    return { label: copy.chat.status.summarizing, startedAt: thinkingStartedAt(st) };
  }

  const draft = draftOf(id);
  const last = st.blocks[st.blocks.length - 1];
  const writing = last?.kind === 'text' && last.streaming ? copy.chat.status.writing : undefined;

  return { peek: draft ? draftLabel(draft) : writing, startedAt: thinkingStartedAt(st) };
}

function isWaitingForRun(id: string | null, bubbleKey: string | null): boolean {
  return isBeingSent(id) || hasPendingBubbles(bubbleKey ?? id) || isAwaitingRun(id);
}

/** Label and clock for the single working line, kept mounted across session startup, handoff, and running status. */
function activeWorkingRow(id: string | null, bubbleKey: string | null, st: TState, tail: Tail): ActiveWorking | null {
  const starting = id ? workspaceStarting.value[id] : undefined;
  const phase = starting?.phase;
  if (phase && phase !== 'failed') {
    const words = copy.chat.status;
    const labels = { session: words.startingSession, project: words.preparingProject(starting.name ?? ''), restoring: words.restoringWork };

    return { label: labels[phase], startedAt: starting.at, from: 10 };
  }

  if (tail?.kind === 'status' && !isFeatureLive(id)) {
    return statusWorkingRow(id, st);
  }

  // Bridge thread creation, `workspace_status: ready`, and the gap between `user` and `run_start`.
  if (!tail && phase !== 'failed' && st.status === 'idle' && isWaitingForRun(id, bubbleKey)) {
    return { label: copy.chat.status.working };
  }

  return null;
}

/** The last line of the conversation. A feature that runs in the chat shows who is working itself. */
export function TailRow({ tail, id, bubbleKey = id, st }: { tail: Tail; id: string | null; bubbleKey?: string | null; st: TState }) {
  const starting = id ? workspaceStarting.value[id] : undefined;
  const working = activeWorkingRow(id, bubbleKey, st, tail);
  const isPreparing = !!starting?.phase && starting.phase !== 'failed';

  // A call that waits for its computer is said to, under whatever else is on screen: its own block is a running call and says nothing of why it is slow.
  return (
    <>
      {working ? (
        <WorkingRow label={working.label} peek={working.peek} startedAt={working.startedAt} from={working.from} />
      ) : (
        !isPreparing && <TailContent tail={tail} id={id} st={st} />
      )}
      {starting && !starting.phase && <WorkingRow label={copy.chat.status.startingComputer} startedAt={starting.at} />}
    </>
  );
}

function TailContent({ tail, id, st }: { tail: Tail; id: string | null; st: TState }) {
  if (!tail) {
    return null;
  }

  switch (tail.kind) {
    case 'activity':
      return <ActivityGroup key={tail.items[0].id} items={tail.items} threadId={id ?? undefined} runStartedAt={st.runStartedAt} active />;
    case 'status':
      return null;
    case 'decision':
      return tail.block.kind === 'ask' ? <PlanApprovalCard b={tail.block} /> : <ApprovalCard b={tail.block} />;
    default:
      return assertNever(tail);
  }
}
