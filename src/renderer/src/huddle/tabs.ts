import { ScrollText, Users } from 'lucide-preact'
import { personaName } from '@/state'
import { stateOf } from '@/agent'
import type { TabInfoSlice } from '@/components/rightpane/tab-def'
import { huddle, memberNames } from './state'

/** The right-pane tabs a huddle adds: the facilitator's work log, an expert's, and the list of experts. */
export const huddleTabInfo: TabInfoSlice<'facilitatorLog' | 'expertLog' | 'experts'> = {
  facilitatorLog: { meta: () => ({ icon: ScrollText, fallback: 'Facilitator' }), label: () => `${personaName()} · Work log`, busy: (_, run) => stateOf(run.threadId).status === 'running' },
  expertLog: {
    meta: () => ({ icon: ScrollText, fallback: 'Work log' }),
    label: (t) => t.title ?? (memberNames.value[t.id] ? `${memberNames.value[t.id]} · Work log` : 'Work log'),
    // Lit while the expert is working, like the facilitator's.
    busy: (t) => huddle.value?.members.find((m) => m.threadId === t.id)?.status === 'running' || stateOf(t.id).status === 'running'
  },
  experts: { meta: () => ({ icon: Users, fallback: 'Experts' }), label: () => 'Experts', busy: () => false }
}
