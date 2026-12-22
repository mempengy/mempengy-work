import { Users } from 'lucide-preact';
import { activeId } from '@/state';
import { stateOf } from '@/agent';
import { findTask } from '../../../shared/transcript';
import type { TabInfoSlice } from '@/components/rightpane/tab-def';
import { copy } from '../../../themes/active';

/** A sub-agent's tab is named after the task it was given. */
const traceLabel = (threadId: string | null, callId: string): string => {
  const d = String(findTask(stateOf(threadId), callId)?.args.description ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  return d ? copy.pane.subagents.named(d.length > 28 ? `${d.slice(0, 27)}…` : d) : copy.pane.subagents.one;
};

export const subagentTabInfo: TabInfoSlice<'trace'> = {
  trace: {
    meta: () => ({ icon: Users, fallback: copy.pane.subagents.one }),
    label: (t) => traceLabel(activeId.value, t.id),
    busy: (t, run) => findTask(stateOf(run.threadId), t.id)?.state === 'running'
  }
};
