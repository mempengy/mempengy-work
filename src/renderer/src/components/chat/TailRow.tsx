import { isFeatureLive } from '@/chat-slots';
import { draftLabel } from '@/tool-drafts';
import { assertNever } from '../../../../shared/assert-never';
import { shouldShowInitialThinking, thinkingStartedAt, type TState } from '../../../../shared/transcript';
import { copy } from '../../../../themes/active';
import { ActivityGroup } from './activity-group';
import { ApprovalCard } from './ApprovalCard';
import { PlanApprovalCard } from './PlanApprovalCard';
import type { Tail } from './split-transcript';
import { ThinkingRow } from './ThinkingRow';

/** At work with nothing to open: a row that says whether it is thinking, writing, or preparing a call. */
function StatusRow({ id, st }: { id: string | null; st: TState }) {
  const draft = draftLabel(id);
  const last = st.blocks[st.blocks.length - 1];
  const isWriting = last?.kind === 'text' && last.streaming;
  const working = isWriting ? copy.chat.status.writing : copy.chat.status.working;

  return (
    <ThinkingRow
      label={st.compacting ? copy.chat.status.summarizing : (draft ?? working)}
      startedAt={draft && !shouldShowInitialThinking(st) ? undefined : thinkingStartedAt(st)}
    />
  );
}

/** The last line of the conversation. A feature that runs in the chat shows who is working itself. */
export function TailRow({ tail, id, st }: { tail: Tail; id: string | null; st: TState }) {
  if (!tail) {
    return null;
  }

  switch (tail.kind) {
    case 'activity':
      return <ActivityGroup key={tail.items[0].id} items={tail.items} threadId={id ?? undefined} active />;
    case 'status':
      return isFeatureLive() ? null : <StatusRow id={id} st={st} />;
    case 'decision':
      return tail.block.kind === 'ask' ? <PlanApprovalCard b={tail.block} /> : <ApprovalCard b={tail.block} />;
    default:
      return assertNever(tail);
  }
}
