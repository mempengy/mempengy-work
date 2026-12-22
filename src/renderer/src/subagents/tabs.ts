import { Users } from 'lucide-preact';
import { activeId } from '@/state';
import { stateOf } from '@/agent';
import { findTask } from '../../../shared/transcript';
import type { TabInfoSlice } from '@/components/rightpane/tab-def';
import { copy } from '../../../themes/active';

/** A sub-agent's tab is named after the task it was given. */
const traceLabel = (threadId: string | null, callId: string): string => {
  const description = String(findTask(stateOf(threadId), callId)?.args.description ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  return description ? copy.pane.subagents.named(description.length > 28 ? `${description.slice(0, 27)}…` : description) : copy.pane.subagents.one;
};

export const subagentTabInfo: TabInfoSlice<'trace'> = {
  trace: {
    meta: () => ({ icon: Users, fallback: copy.pane.subagents.one }),
    label: (tab) => traceLabel(activeId.value, tab.id),
    busy: (tab, run) => findTask(stateOf(run.threadId), tab.id)?.state === 'running'
  }
};
