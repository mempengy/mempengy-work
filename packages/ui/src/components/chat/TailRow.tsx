import { isFeatureLive } from '@/chat-slots';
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

/** At work with nothing to open: a row that says whether it is writing, or preparing a call. */
function StatusRow({ id, st }: { id: string | null; st: TState }) {
  const draft = draftOf(id);
  const last = st.blocks[st.blocks.length - 1];
  const isWriting = last?.kind === 'text' && last.streaming;
  const writing = isWriting ? copy.chat.status.writing : undefined;
  if (st.compacting) {
    return <WorkingRow label={copy.chat.status.summarizing} startedAt={thinkingStartedAt(st)} />;
  }

  return <WorkingRow peek={draft ? draftLabel(draft) : writing} startedAt={thinkingStartedAt(st)} />;
}

/** The last line of the conversation. A feature that runs in the chat shows who is working itself. */
export function TailRow({ tail, id, st }: { tail: Tail; id: string | null; st: TState }) {
  const starting = id ? workspaceStarting.value[id] : undefined;
  if (starting?.phase && starting.phase !== 'failed') {
    const words = copy.chat.status;
    const labels = { session: words.startingSession, project: words.preparingProject(starting.name ?? ''), restoring: words.restoringWork };

    return <WorkingRow label={labels[starting.phase]} startedAt={starting.at} from={10} />;
  }

  // A call that waits for its computer is said to, under whatever else is on screen: its own block is a running call and says nothing of why it is slow.
  return (
    <>
      <TailContent tail={tail} id={id} st={st} />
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
      return isFeatureLive(id) ? null : <StatusRow id={id} st={st} />;
    case 'decision':
      return tail.block.kind === 'ask' ? <PlanApprovalCard b={tail.block} /> : <ApprovalCard b={tail.block} />;
    default:
      return assertNever(tail);
  }
}
