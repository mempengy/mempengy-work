import { Users } from 'lucide-preact'
import { activeId } from '@/state'
import { stateOf } from '@/agent'
import { findTask } from '../../../shared/transcript'
import type { TabInfoSlice } from '@/components/rightpane/tab-def'

/** A sub-agent's tab is named after the task it was given. */
const traceLabel = (threadId: string | null, callId: string): string => {
  const d = String(findTask(stateOf(threadId), callId)?.args.description ?? '').replace(/\s+/g, ' ').trim()
  return d ? `Subagent: ${d.length > 28 ? d.slice(0, 27) + '…' : d}` : 'Subagent'
}

export const subagentTabInfo: TabInfoSlice<'trace'> = {
  trace: {
    meta: () => ({ icon: Users, fallback: 'Subagent' }),
    label: (t) => traceLabel(activeId.value, t.id),
    busy: (t, run) => findTask(stateOf(run.threadId), t.id)?.state === 'running'
  }
}
